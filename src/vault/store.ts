/**
 * Everything the server remembers, in SQLite inside one Durable Object.
 *
 * Every method is synchronous SQL with no outside calls in between, so each one
 * is atomic: two approvals can never both claim the same proposal.
 */

/** The part of Durable Object SQL storage we use. Lets tests run it on Node's SQLite. */
export interface Sql {
  exec(query: string, ...values: (string | number | null)[]): { toArray(): Record<string, any>[] };
}

/**
 * pending   waiting for a person
 * creating  approved, being sent to Procore right now
 * created   saved in Procore and read back
 * rejected  turned down by a person
 * failed    Procore refused it; nothing was saved
 * uncertain it may or may not be in Procore; a person has to look
 */
export type ProposalStatus = 'pending' | 'creating' | 'created' | 'rejected' | 'failed' | 'uncertain';

export interface ProposalRow {
  id: string;
  company: string;
  status: ProposalStatus;
  /** JSON: what the person sees and what will be created. */
  plan: string;
  /** JSON: look-alike records the proposer's sign-in found. */
  duplicates: string;
  /** JSON: look-alike records an approver's sign-in found later. */
  approverDuplicates: string | null;
  created: number;
  createdBy: string;
  decided: number | null;
  decidedBy: string | null;
  recordId: string | null;
  note: string | null;
}

export interface AuditRow {
  at: number;
  who: string;
  action: string;
  detail: string | null;
}

const DAY_MS = 86_400_000;
const LEASE_MS = 30_000;
/** Creating a record normally takes a few seconds. After this long, the request that did it is gone. */
const CREATING_STUCK_MS = 120_000;
/** Claude's own access lasts 30 days at most, so tokens unused for longer have no purpose. */
const UNUSED_SIGN_IN_MS = 30 * DAY_MS;
const MAX_PENDING = 100;
const COLUMNS = `id, company, status, plan, duplicates, approver_duplicates AS approverDuplicates, created, created_by AS createdBy, decided,
  decided_by AS decidedBy, record_id AS recordId, note`;

export class VaultStore {
  constructor(private readonly sql: Sql) {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS sign_ins(
        person TEXT PRIMARY KEY, data TEXT NOT NULL, saved INTEGER NOT NULL,
        lease TEXT, lease_until INTEGER, paused_until INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS sessions(
        id TEXT PRIMARY KEY, person TEXT NOT NULL, email TEXT NOT NULL, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS proposals(
        id TEXT PRIMARY KEY, company TEXT NOT NULL, fingerprint TEXT NOT NULL,
        status TEXT NOT NULL, plan TEXT NOT NULL, duplicates TEXT NOT NULL, approver_duplicates TEXT,
        created INTEGER NOT NULL, created_by TEXT NOT NULL,
        decided INTEGER, decided_by TEXT, record_id TEXT, note TEXT);
      CREATE INDEX IF NOT EXISTS proposals_by_fingerprint ON proposals(company, fingerprint);
      CREATE TABLE IF NOT EXISTS audit(
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, who TEXT NOT NULL,
        action TEXT NOT NULL, detail TEXT);`);
  }

  private rows<T>(query: string, ...values: (string | number | null)[]): T[] {
    return this.sql.exec(query, ...values).toArray() as T[];
  }

  // Each person's Procore sign-in (the data is encrypted before it gets here)

  signIn(person: string): string | null {
    return this.rows<{ data: string }>('SELECT data FROM sign_ins WHERE person = ?', person)[0]?.data ?? null;
  }

  /** Store a fresh sign-in. It replaces an older one, including a refresh of it that is still running. */
  saveSignIn(person: string, data: string, now: number): void {
    this.sql.exec('DELETE FROM sign_ins WHERE saved <= ?', now - UNUSED_SIGN_IN_MS);
    this.sql.exec(
      `INSERT INTO sign_ins(person, data, saved) VALUES(?, ?, ?)
       ON CONFLICT(person) DO UPDATE SET data = excluded.data, saved = excluded.saved, lease = NULL, lease_until = NULL`,
      person,
      data,
      now,
    );
  }

  /** Take the lease for refreshing. Null when someone else has it, or there is nothing to refresh. */
  beginRefresh(person: string, lease: string, now: number): string | null {
    // A lease that ran out may have used up the refresh token, so never continue with the old one.
    this.sql.exec('DELETE FROM sign_ins WHERE person = ? AND lease_until <= ?', person, now);
    return (
      this.rows<{ data: string }>(
        'UPDATE sign_ins SET lease = ?, lease_until = ? WHERE person = ? AND lease IS NULL RETURNING data',
        lease,
        now + LEASE_MS,
        person,
      )[0]?.data ?? null
    );
  }

  /** Store the result of a refresh; null forgets the sign-in. Does nothing if the lease was lost. */
  finishRefresh(person: string, lease: string, data: string | null, now: number): void {
    if (data === null) this.sql.exec('DELETE FROM sign_ins WHERE person = ? AND lease = ?', person, lease);
    else {
      this.sql.exec(
        'UPDATE sign_ins SET data = ?, saved = ?, lease = NULL, lease_until = NULL WHERE person = ? AND lease = ?',
        data,
        now,
        person,
        lease,
      );
    }
  }

  forgetSignIn(person: string): string | null {
    const data = this.signIn(person);
    this.sql.exec('DELETE FROM sign_ins WHERE person = ?', person);
    return data;
  }

  /** Procore counts requests per user, so the wait after "too many requests" is kept per user too. */
  pause(person: string, until: number): void {
    this.sql.exec('UPDATE sign_ins SET paused_until = max(paused_until, ?) WHERE person = ?', until, person);
  }

  pausedUntil(person: string): number {
    return this.rows<{ t: number }>('SELECT paused_until AS t FROM sign_ins WHERE person = ?', person)[0]?.t ?? 0;
  }

  // Browser sessions (ids are stored as hashes)

  createSession(idHash: string, person: string, email: string, csrf: string, expires: number, now: number): void {
    this.sql.exec('DELETE FROM sessions WHERE expires <= ?', now);
    this.sql.exec('INSERT INTO sessions(id, person, email, csrf, expires) VALUES(?, ?, ?, ?, ?)', idHash, person, email, csrf, expires);
  }

  session(idHash: string, now: number): { person: string; email: string; csrf: string } | null {
    return (
      this.rows<{ person: string; email: string; csrf: string }>(
        'SELECT person, email, csrf FROM sessions WHERE id = ? AND expires > ?',
        idHash,
        now,
      )[0] ?? null
    );
  }

  endSession(idHash: string): void {
    this.sql.exec('DELETE FROM sessions WHERE id = ?', idHash);
  }

  // Proposals

  /**
   * Save a proposal. If the same one is already open, return that instead, so a
   * repeated request from Claude never puts two copies in front of the approver.
   */
  propose(p: {
    id: string;
    company: string;
    fingerprint: string;
    plan: string;
    duplicates: string;
    createdBy: string;
    now: number;
  }): { proposal: ProposalRow; existing: boolean } | { full: true } {
    const open = this.rows<ProposalRow>(
      `SELECT ${COLUMNS} FROM proposals
       WHERE company = ? AND fingerprint = ? AND status IN ('pending', 'creating', 'uncertain') LIMIT 1`,
      p.company,
      p.fingerprint,
    )[0];
    if (open) return { proposal: open, existing: true };
    const pending = this.rows<{ n: number }>("SELECT count(*) AS n FROM proposals WHERE company = ? AND status = 'pending'", p.company)[0].n;
    if (pending >= MAX_PENDING) return { full: true };
    this.sql.exec(
      `INSERT INTO proposals(id, company, fingerprint, status, plan, duplicates, created, created_by)
       VALUES(?, ?, ?, 'pending', ?, ?, ?, ?)`,
      p.id,
      p.company,
      p.fingerprint,
      p.plan,
      p.duplicates,
      p.now,
      p.createdBy,
    );
    return { proposal: this.proposal(p.id)!, existing: false };
  }

  proposal(id: string): ProposalRow | null {
    return this.rows<ProposalRow>(`SELECT ${COLUMNS} FROM proposals WHERE id = ?`, id)[0] ?? null;
  }

  /**
   * Every open proposal and the newest decided ones. Ones that need checking come first,
   * because they hold up the rest, then ones that wait. With `createdBy`, only that person's.
   */
  proposals(company: string, createdBy: string | null, decided: number): ProposalRow[] {
    const select = (open: boolean, limit: number) =>
      this.rows<ProposalRow>(
        `SELECT ${COLUMNS} FROM proposals
         WHERE company = ? AND (? IS NULL OR created_by = ?) AND status ${open ? '' : 'NOT'} IN ('pending', 'creating', 'uncertain')
         ORDER BY status = 'pending', created DESC LIMIT ?`,
        company,
        createdBy,
        createdBy,
        limit,
      );
    return [...select(true, -1), ...select(false, decided)];
  }

  /** An earlier proposal with exactly the same content that was created. */
  createdTwin(company: string, fingerprint: string): { id: string; recordId: string | null } | null {
    return (
      this.rows<{ id: string; recordId: string | null }>(
        `SELECT id, record_id AS recordId FROM proposals
         WHERE company = ? AND fingerprint = ? AND status = 'created' ORDER BY created DESC LIMIT 1`,
        company,
        fingerprint,
      )[0] ?? null
    );
  }

  setApproverDuplicates(id: string, duplicates: string): void {
    this.sql.exec("UPDATE proposals SET approver_duplicates = ? WHERE id = ? AND status = 'pending'", duplicates, id);
  }

  reject(id: string, who: string, now: number): boolean {
    return this.move(id, 'pending', { status: 'rejected', who, now, recordId: null, note: null });
  }

  /**
   * Claim a pending proposal for creating. Only one request can win, and nothing can
   * be claimed while an earlier one is unfinished or unexplained.
   */
  claim(id: string, who: string, now: number): boolean {
    return (
      this.rows(
        `UPDATE proposals SET status = 'creating', decided = ?, decided_by = ?, note = NULL
         WHERE id = ? AND status = 'pending' AND NOT EXISTS(
           SELECT 1 FROM proposals AS other
           WHERE other.company = proposals.company AND other.status IN ('creating', 'uncertain'))
         RETURNING id`,
        now,
        who,
        id,
      ).length === 1
    );
  }

  finish(id: string, status: 'created' | 'failed' | 'uncertain' | 'pending', recordId: string | null, note: string | null): void {
    this.sql.exec(
      `UPDATE proposals SET status = ?, record_id = ?, note = ? WHERE id = ? AND status = 'creating'`,
      status,
      recordId,
      note,
      id,
    );
  }

  /** A person looked in Procore and says whether the record is there. */
  resolve(id: string, isInProcore: boolean, who: string, now: number): boolean {
    // If the request that was creating it died, it never reported back; after a while it counts as uncertain too.
    this.sql.exec(
      "UPDATE proposals SET status = 'uncertain' WHERE id = ? AND status = 'creating' AND decided <= ?",
      id,
      now - CREATING_STUCK_MS,
    );
    return this.move(id, 'uncertain', {
      status: isInProcore ? 'created' : 'pending',
      who,
      now,
      recordId: isInProcore ? (this.proposal(id)?.recordId ?? null) : null,
      note: isInProcore ? 'Checked in Procore by hand' : 'Checked by hand: not in Procore',
    });
  }

  private move(
    id: string,
    from: ProposalStatus,
    to: { status: ProposalStatus; who: string; now: number; recordId: string | null; note: string | null },
  ): boolean {
    return (
      this.rows(
        `UPDATE proposals SET status = ?, decided = ?, decided_by = ?, record_id = ?, note = ?
         WHERE id = ? AND status = ? RETURNING id`,
        to.status,
        to.now,
        to.who,
        to.recordId,
        to.note,
        id,
        from,
      ).length === 1
    );
  }

  // Activity log

  addAudit(at: number, who: string, action: string, detail: string | null): void {
    this.sql.exec('INSERT INTO audit(at, who, action, detail) VALUES(?, ?, ?, ?)', at, who, action, detail);
    this.sql.exec('DELETE FROM audit WHERE id <= (SELECT max(id) FROM audit) - 5000');
  }

  audit(limit: number): AuditRow[] {
    return this.rows<AuditRow>('SELECT at, who, action, detail FROM audit ORDER BY id DESC LIMIT ?', limit);
  }
}

/** The same methods, called across the Durable Object boundary. */
export type Vault = {
  [K in keyof VaultStore]: (...args: Parameters<VaultStore[K]>) => Promise<ReturnType<VaultStore[K]>>;
};

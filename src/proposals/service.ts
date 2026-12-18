/**
 * Propose, approve, reject.
 *
 * Claude can only reach `propose`. `approve` is called by the approvals page after
 * a person on the approver list clicks the button. Looking things up for a proposal
 * uses the proposer's own Procore sign-in; creating the record uses the approver's.
 */
import { sha256 } from '../crypto';
import type { Person } from '../env';
import type { Row } from '../procore/api';
import type { ProcoreClient } from '../procore/client';
import { badInput, ProcoreError } from '../procore/errors';
import type { ProposalRow, ProposalStatus, Vault } from '../vault/store';
import { type Draft, looksLike, matchesDraft, noteText, withoutNumber } from './draft';

/** The proposal as a person reads it: names, not ids. */
export interface Summary {
  kind: Draft['kind'];
  project: string;
  projectId: number;
  title: string;
  /** Label and value, in the order to show them. */
  details: [string, string][];
  text: string;
}

export interface PossibleDuplicate {
  recordId: string;
  label: string;
}

export interface DuplicateCheck {
  found: PossibleDuplicate[];
  /** False when there were too many records to check them all. */
  complete: boolean;
}

export interface Proposal {
  id: string;
  status: ProposalStatus;
  summary: Summary;
  duplicates: DuplicateCheck;
  created: number;
  createdBy: string;
  decided: number | null;
  decidedBy: string | null;
  recordId: string | null;
  note: string | null;
}

interface Plan {
  draft: Draft;
  summary: Summary;
}

export type ApprovalResult =
  | { outcome: 'created'; message: string }
  | { outcome: 'review_again' | 'blocked' | 'not_pending' | 'failed' | 'try_again' | 'uncertain'; message: string };

export interface ServiceOptions {
  /** Identifies the company, so proposals never cross over to another one. */
  company: string;
  creatingEnabled: boolean;
}

const newId = () =>
  `PCP-${[...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()}`;

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });

export function toProposal(row: ProposalRow): Proposal {
  const { company: _company, plan, duplicates, ...rest } = row;
  return { ...rest, summary: (JSON.parse(plan) as Plan).summary, duplicates: JSON.parse(duplicates) as DuplicateCheck };
}

export class ProposalService {
  constructor(
    /** Procore as this person sees it. */
    private readonly procoreFor: (person: Person) => ProcoreClient,
    private readonly vault: Vault,
    private readonly options: ServiceOptions,
  ) {}

  get creatingEnabled(): boolean {
    return this.options.creatingEnabled;
  }

  async propose(draft: Draft, who: Person): Promise<{ proposal: Proposal; existing: boolean }> {
    const procore = this.procoreFor(who);
    const summary = await this.describe(procore, draft);
    const fingerprint = await sha256(JSON.stringify(draft));
    const duplicates = await this.findDuplicates(procore, draft, fingerprint);

    const id = newId();
    const saved = await this.vault.propose({
      id,
      company: this.options.company,
      fingerprint,
      plan: JSON.stringify({ draft, summary } satisfies Plan),
      duplicates: JSON.stringify(duplicates),
      createdBy: who.email,
      now: Date.now(),
    });
    if ('full' in saved) throw badInput('Too many proposals are waiting. Someone has to approve or reject some first');
    if (!saved.existing) await this.log(who, 'proposed', id);
    return { proposal: toProposal(saved.proposal), existing: saved.existing };
  }

  /** With `createdBy`, only that person's proposals. */
  async list(createdBy: string | null, limit = 50): Promise<Proposal[]> {
    return (await this.vault.proposals(this.options.company, createdBy, limit)).map(toProposal);
  }

  async reject(id: string, who: Person): Promise<boolean> {
    if (!(await this.load(id))) return false;
    const done = await this.vault.reject(id, who.email, Date.now());
    if (done) await this.log(who, 'rejected', id);
    return done;
  }

  async resolve(id: string, isInProcore: boolean, who: Person): Promise<boolean> {
    if (!(await this.load(id))) return false;
    const done = await this.vault.resolve(id, isInProcore, who.email, Date.now());
    if (done) await this.log(who, isInProcore ? 'confirmed in Procore' : 'confirmed not in Procore', id);
    return done;
  }

  /**
   * Create an approved proposal once.
   *
   * 1. Check that the project and people are still what the person saw.
   * 2. Look for new look-alikes. If one appeared, show it and ask again.
   * 3. Claim the proposal in the vault, so a double click cannot create two.
   * 4. Send it, read it back, and compare.
   */
  async approve(id: string, who: Person): Promise<ApprovalResult> {
    if (!this.options.creatingEnabled) {
      return { outcome: 'blocked', message: 'Creating records is switched off on this server (CREATING_ENABLED).' };
    }
    const row = await this.load(id);
    if (row?.status !== 'pending') {
      return { outcome: 'not_pending', message: 'This proposal is no longer waiting for approval.' };
    }
    const { draft, summary } = JSON.parse(row.plan) as Plan;
    const procore = this.procoreFor(who);

    try {
      const current = await this.describe(procore, draft);
      if (JSON.stringify(current) !== JSON.stringify(summary)) {
        return {
          outcome: 'blocked',
          message: 'The project or the RFI Manager was renamed in Procore since this was proposed. Reject it and ask for a new proposal.',
        };
      }
      const shown = new Set((JSON.parse(row.duplicates) as DuplicateCheck).found.map((d) => d.recordId));
      const found = await this.findDuplicates(procore, draft, null);
      if (found.found.some((d) => !shown.has(d.recordId))) {
        await this.vault.setDuplicates(id, JSON.stringify(found));
        return { outcome: 'review_again', message: 'A similar record has appeared in Procore. Check it below, then approve again if this one is still right.' };
      }
    } catch (error) {
      if (error instanceof ProcoreError) return { outcome: 'try_again', message: `Nothing was created. ${error.message}.` };
      throw error;
    }

    if (!(await this.vault.claim(id, who.email, Date.now()))) {
      return { outcome: 'blocked', message: 'Another record is being created or needs checking first. Nothing was created.' };
    }
    await this.log(who, 'approved', id);
    const result = await this.create(procore, id, draft);
    await this.log(who, result.outcome === 'created' ? 'created in Procore' : `creating: ${result.outcome}`, id);
    return result;
  }

  private async create(procore: ProcoreClient, id: string, draft: Draft): Promise<ApprovalResult> {
    const isRfi = draft.kind === 'rfi';
    let recordId: string | null = null;
    try {
      const saved = isRfi
        ? await procore.createDraftRfi(draft.projectId, { ...draft, reference: id })
        : await procore.createNote(draft.projectId, { ...draft, comment: noteText(draft.comment, id) });
      recordId = Number.isSafeInteger(saved?.id) ? String(saved.id) : null;
      if (!recordId) return await this.unclear(id, null, 'Procore answered without a record number.');

      const readBack = isRfi ? await procore.rawRfi(draft.projectId, saved.id) : await procore.rawNote(draft.projectId, saved.id);
      if (!matchesDraft(readBack, draft, id)) {
        return await this.unclear(id, recordId, `Procore saved record ${recordId}, but it does not match what was approved.`);
      }
      const note = isRfi
        ? 'Saved as a draft RFI. Open it in Procore to review and send it'
        : readBack.status === 'pending'
          ? 'Saved as pending. Someone with Admin on the Daily Log tool still has to approve it in Procore'
          : null;
      await this.vault.finish(id, 'created', recordId, note);
      return { outcome: 'created', message: `Created in Procore. ${note ? `${note}.` : ''}`.trim() };
    } catch (error) {
      // Once a record exists, no later error can mean "nothing was saved".
      if (!recordId && error instanceof ProcoreError && error.definite) {
        const refused = error.code === 'refused';
        await this.vault.finish(id, refused ? 'failed' : 'pending', null, error.message);
        return { outcome: refused ? 'failed' : 'try_again', message: `Nothing was created. ${error.message}.` };
      }
      const reason = error instanceof ProcoreError ? error.message : 'The answer from Procore could not be read';
      return this.unclear(id, recordId, `${reason}. The record may have been saved.`);
    }
  }

  private async unclear(id: string, recordId: string | null, message: string): Promise<ApprovalResult> {
    await this.vault.finish(id, 'uncertain', recordId, message);
    return { outcome: 'uncertain', message };
  }

  private async load(id: string): Promise<ProposalRow | null> {
    const row = await this.vault.proposal(id);
    return row?.company === this.options.company ? row : null;
  }

  private log(who: Person, action: string, detail: string): Promise<void> {
    return this.vault.addAudit(Date.now(), who.email, action, detail);
  }

  /** Look up the project and people, refuse what doesn't fit, and return names for the person approving. */
  private async describe(procore: ProcoreClient, draft: Draft): Promise<Summary> {
    const project = await procore.project(draft.projectId);
    const base = { project: project.name, projectId: project.id };
    if (draft.kind === 'rfi') {
      return {
        ...base,
        kind: 'rfi',
        title: draft.subject,
        details: [
          ['RFI Manager', await procore.rfiManagerName(draft.projectId, draft.managerId)],
          ...(draft.drawingNumber ? [['Drawing', draft.drawingNumber] as [string, string]] : []),
        ],
        text: draft.question,
      };
    }
    if (await procore.isDayComplete(draft.projectId, draft.date)) {
      throw badInput(`The daily log for ${draft.date} is marked complete. Someone has to reopen that day in Procore first`);
    }
    return {
      ...base,
      kind: 'note',
      title: `For ${weekday(draft.date)}, ${draft.date}`,
      details: draft.isIssue ? [['Flagged', 'As an issue affecting the project']] : [],
      text: draft.comment,
    };
  }

  /** An RFI with the same subject in this project, or the same note on the same day. */
  private async findDuplicates(procore: ProcoreClient, draft: Draft, fingerprint: string | null): Promise<DuplicateCheck> {
    const { rows, complete } =
      draft.kind === 'rfi' ? await procore.searchRfis(draft.projectId, draft.subject) : await procore.notes(draft.projectId, draft.date);
    const isSame = (r: Row) =>
      draft.kind === 'rfi' ? looksLike(r.subject, draft.subject) : looksLike(withoutNumber(r.comment), draft.comment);
    const label = (r: Row) =>
      draft.kind === 'rfi'
        ? `${r.full_number || r.number ? `RFI ${r.full_number ?? r.number}` : 'Draft RFI'} "${r.subject}", ${String(r.status).replaceAll('_', ' ')}`
        : `Note by ${r.created_by?.name ?? 'someone'}: "${String(r.comment).slice(0, 200)}"`;
    const found = rows.filter(isSame).slice(0, 10).map((r) => ({ recordId: String(r.id), label: label(r) }));

    const twin = fingerprint ? await this.vault.createdTwin(this.options.company, fingerprint) : null;
    if (twin?.recordId && !found.some((d) => d.recordId === twin.recordId)) {
      found.push({ recordId: twin.recordId, label: `Created earlier through this server as ${twin.id}` });
    }
    return { found, complete };
  }
}

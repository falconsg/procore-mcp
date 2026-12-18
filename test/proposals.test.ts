import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type DemoEnvironment, demoEnvironment } from '../demo/environment';
import { CLINIC, demoDay, FakeProcore, type Misbehavior, PEOPLE } from '../demo/fake-procore';
import { type Draft, NoteInput, noteFrom, RfiInput, rfiFrom } from '../src/proposals/draft';
import { duplicatesForApprover, type ProposalService } from '../src/proposals/service';

const rfi = rfiFrom({
  project_id: CLINIC, subject: 'Temporary power', question: 'May we feed level 2 from LP-1?\n\nSee E-201.', rfi_manager_id: PEOPLE.morgan.id, drawing_number: 'E-201',
});
const note = noteFrom({ project_id: CLINIC, date: demoDay(0), comment: 'Rough-in stopped at grid B.', is_issue: true });

let demo: DemoEnvironment;
let proposals: ProposalService;
beforeEach(async () => {
  vi.useRealTimers();
  demo = await demoEnvironment();
  proposals = demo.services.proposals;
});
const propose = async (draft: Draft = rfi) => (await proposals.propose(draft, demo.jordan)).proposal;
const find = async (id: string) => (await proposals.list(null)).find((p) => p.id === id)!;
const onPage = async (id: string) => duplicatesForApprover(await find(id)).found;
/** Click the button on a freshly loaded page. */
const approve = async (id: string) => proposals.approve(id, demo.morgan, (await onPage(id)).map((d) => d.id));

describe('proposing', () => {
  it('shows names and creates nothing', async () => {
    expect(await propose()).toMatchObject({
      status: 'pending',
      createdBy: 'jordan@example.com',
      summary: { project: 'Riverside Clinic Addition', title: 'Temporary power', details: [['RFI Manager', 'Morgan Example'], ['Drawing', 'E-201']] },
    });
    expect((await propose(note)).summary.title).toMatch(/^For \w+day, \d{4}-\d{2}-\d{2}$/);
    expect(demo.procore.creates).toHaveLength(0);
  });

  it('returns the open proposal when the same one comes again', async () => {
    const first = await propose();
    expect(await proposals.propose(rfi, demo.jordan)).toMatchObject({ existing: 'mine', proposal: { id: first.id } });
    expect(await proposals.list(null)).toHaveLength(1);
  });

  it('refuses an RFI Manager the project does not offer, and a day that is marked complete', async () => {
    await expect(propose({ ...rfi, managerId: 999 } as Draft)).rejects.toThrow(/cannot be RFI Manager/);
    await expect(propose({ ...note, date: demoDay(-2) } as Draft)).rejects.toThrow(/marked complete/);
    expect(await proposals.list(null)).toHaveLength(0);
  });

  it('checks the input strictly', () => {
    const goodRfi = { project_id: 1, subject: 'Rebar < 3 in apart & tied?', question: 'Line one\nline two', rfi_manager_id: 2 };
    const goodNote = { project_id: 1, date: '2026-12-15', comment: 'Fine' };
    expect(RfiInput.safeParse(goodRfi).success).toBe(true);
    expect(NoteInput.safeParse(goodNote).success).toBe(true);
    for (const bad of [
      { ...goodRfi, subject: '' },
      { ...goodRfi, subject: 'two\nlines' },
      { ...goodRfi, question: 'visible\u202Ehidden' },
      { ...goodRfi, question: 'tab\tbell\u0007' },
      { ...goodRfi, question: '<b>bold</b>' },
      { ...goodRfi, question: 'a &lt;b&gt;' },
      { ...goodRfi, project_id: '1/../2' },
      { ...goodRfi, draft: false },
    ]) {
      expect(RfiInput.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    for (const bad of [{ ...goodNote, date: '2026-02-30' }, { ...goodNote, date: 'today' }, { ...goodNote, status: 'approved' }]) {
      expect(NoteInput.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('approving', () => {
  it("creates a draft RFI once, with the approver's Procore sign-in, and reads it back", async () => {
    const { id } = await propose();
    expect(await approve(id)).toMatchObject({ outcome: 'created', message: expect.stringContaining('draft RFI') });
    expect(demo.procore.creates).toEqual([
      {
        path: `/rest/v1.0/projects/${CLINIC}/rfis`,
        by: 'morgan@example.com',
        body: {
          rfi: {
            draft: true, subject: 'Temporary power', question: { body: 'May we feed level 2 from LP-1?\n\nSee E-201.' },
            rfi_manager_id: 502, reference: id, drawing_number: 'E-201',
          },
        },
      },
    ]);
    expect(await find(id)).toMatchObject({ status: 'created', recordId: '9500', decidedBy: 'morgan@example.com' });
    expect((await approve(id)).outcome).toBe('not_pending');
  });

  it('adds a note that ends with the proposal number', async () => {
    const { id } = await propose(note);
    expect((await approve(id)).outcome).toBe('created');
    expect(demo.procore.creates[0].body).toEqual({ notes_log: { date: demoDay(0), comment: `Rough-in stopped at grid B. [${id}]`, is_issue_day: true } });
  });

  it('says when a note still needs approval inside Procore', async () => {
    demo.procore.collaborators.add(PEOPLE.morgan.id);
    const { id } = await propose(note);
    expect((await approve(id)).message).toMatch(/pending.*Admin on the Daily Log/);
  });

  it('creates one record for a double click', async () => {
    const { id } = await propose();
    const results = await Promise.all([approve(id), approve(id), approve(id)]);
    expect(results.filter((r) => r.outcome === 'created')).toHaveLength(1);
    expect(demo.procore.creates).toHaveLength(1);
  });

  it('does nothing while creating is switched off', async () => {
    demo = await demoEnvironment({ CREATING_ENABLED: undefined });
    proposals = demo.services.proposals;
    expect((await approve((await propose()).id)).outcome).toBe('blocked');
    expect(demo.procore.creates).toHaveLength(0);
  });

  it('does not create what was rejected', async () => {
    const { id } = await propose();
    expect(await proposals.reject(id, demo.morgan)).toBe(true);
    expect((await approve(id)).outcome).toBe('not_pending');
    expect(demo.procore.creates).toHaveLength(0);
  });

  it('stops when a name changed since the proposal', async () => {
    const { id } = await propose();
    demo.procore.data.projects[0].name = 'Another Name';
    expect(await approve(id)).toMatchObject({ outcome: 'blocked', message: expect.stringContaining('renamed') });
    expect(demo.procore.creates).toHaveLength(0);
  });

  it('stops when the day was marked complete in the meantime', async () => {
    const { id } = await propose(note);
    demo.procore.data.completedDays.push(`${CLINIC}:${demoDay(0)}`);
    expect(await approve(id)).toMatchObject({ outcome: 'try_again', message: expect.stringContaining('marked complete') });
    expect((await find(id)).status).toBe('pending');
  });

  it("cannot act on another company's proposals", async () => {
    const { id } = await propose();
    const { buildServices } = await import('../src/services');
    const other = buildServices({ ...demo.env, PROCORE_COMPANY_ID: '77' }, demo.vault, demo.procore.fetch).proposals;
    expect((await other.approve(id, demo.morgan, [])).outcome).toBe('not_pending');
    expect(await other.reject(id, demo.morgan)).toBe(false);
    expect(await other.list(null)).toEqual([]);
  });
});

describe('look-alikes', () => {
  it('warns about an RFI with the same subject, ignoring capitals', async () => {
    const { duplicates } = await propose({ ...rfi, subject: 'Door Hardware for exam rooms' } as Draft);
    expect(duplicates).toEqual({ complete: true, found: [{ id: '9002', label: 'RFI 13 "Door hardware for exam rooms", open' }] });
  });

  it('warns when the same thing was created before', async () => {
    await approve((await propose(note)).id);
    const again = await propose(note);
    expect(again.duplicates.found).toHaveLength(1);
    expect(again.duplicates.found[0].label).toContain('Note by Morgan Example');
  });

  it('asks again when one appears between proposing and approving', async () => {
    const { id } = await propose();
    demo.procore.data.rfis.push({ ...demo.procore.data.rfis[0], id: 9300, subject: 'Temporary power' });
    expect((await approve(id)).outcome).toBe('review_again');
    expect(await onPage(id)).toHaveLength(1);
    // A colleague's older page did not show it, so approving there asks again too.
    expect((await proposals.approve(id, demo.morgan, [])).outcome).toBe('review_again');
    expect(demo.procore.creates).toHaveLength(0);
    expect((await approve(id)).outcome).toBe('created');
  });

  it('warns about a record a person confirmed by hand, even if the search misses it', async () => {
    const first = await propose();
    demo.procore.nextCreate = 'saved_but_no_answer';
    await approve(first.id);
    await proposals.resolve(first.id, true, demo.morgan);
    demo.procore.data.rfis.pop(); // as if Procore's search did not return drafts
    expect((await propose()).duplicates.found).toEqual([{ id: first.id, label: `Created earlier through this server as ${first.id}` }]);
  });

  it('warns about a note that is still pending in Procore', async () => {
    demo.procore.collaborators.add(PEOPLE.morgan.id);
    await approve((await propose(note)).id);
    demo.procore.data.logs.notes_logs.at(-1)!.comment = 'Rough-in stopped at grid B.';
    expect((await propose(note)).duplicates.found[0].label).toContain('Note by Morgan Example');
  });

  it('does not tell the proposer about a private RFI that only the approver can see', async () => {
    const secret = demo.procore.data.rfis.find((r) => r.id === 9004)!;
    const { id, duplicates } = await propose({ ...rfi, subject: secret.subject } as Draft);
    expect(duplicates.found).toEqual([]);
    expect((await approve(id)).outcome).toBe('review_again');
    expect((await onPage(id))[0].id).toBe('9004');
    expect((await proposals.list(demo.jordan.email))[0].duplicates.found).toEqual([]);
    // The same the other way round: Jordan repeats what Morgan proposed.
    const mine = await proposals.propose({ ...rfi, subject: secret.subject, question: 'Other' } as Draft, demo.morgan);
    expect(mine.proposal.duplicates.found).toHaveLength(1);
    const again = await proposals.propose({ ...rfi, subject: secret.subject, question: 'Other' } as Draft, demo.jordan);
    expect(again).toMatchObject({ existing: 'a colleague', proposal: { id: mine.proposal.id, duplicates: { found: [] } } });
  });
});

describe('when Procore does not answer clearly', () => {
  it.each<[Misbehavior, number]>([
    ['saved_but_no_answer', 1],
    ['not_saved_no_answer', 0],
    ['saves_wrong_text', 1],
  ])('%s: stops everything until a person looks, and never retries', async (behavior, saved) => {
    const before = demo.procore.data.rfis.length;
    const { id } = await propose();
    const other = await propose(note);
    demo.procore.nextCreate = behavior;
    expect((await approve(id)).outcome).toBe('uncertain');
    expect(demo.procore.data.rfis.length - before).toBe(saved);
    expect((await approve(other.id)).outcome).toBe('blocked');
    expect(demo.procore.creates).toHaveLength(1);

    expect(await proposals.resolve(id, saved === 1, demo.morgan)).toBe(true);
    expect((await find(id)).status).toBe(saved ? 'created' : 'pending');
    expect((await approve(other.id)).outcome).toBe('created');
  });

  it('says so when the record was created but could not be checked', async () => {
    const { id } = await propose();
    const { buildServices } = await import('../src/services');
    const cutOff = buildServices(demo.env, demo.vault, async (input, init) =>
      /rfis\/9500/.test(input) ? FakeProcore.tooMany(1800) : demo.procore.fetch(input, init),
    );
    expect(await cutOff.proposals.approve(id, demo.morgan, [])).toMatchObject({
      outcome: 'uncertain',
      message: expect.stringMatching(/^Procore created record 9500, but it could not be checked/),
    });
  });

  it('marks a clear refusal as failed and carries on', async () => {
    const { id } = await propose();
    demo.procore.nextCreate = 'refuses';
    expect(await approve(id)).toEqual({ outcome: 'failed', message: 'Nothing was created. Procore refused the request: The record is not valid.' });
    expect((await approve((await propose(note)).id)).outcome).toBe('created');
  });

  it('does not repeat a create after "too many requests", but lets the person try again', async () => {
    const { id } = await propose(note);
    const realFetch = demo.procore.fetch;
    let posts = 0;
    const { buildServices } = await import('../src/services');
    const limited = buildServices(demo.env, demo.vault, async (input, init) => {
      if (init?.method === 'POST' && input.includes('/rest/')) {
        posts += 1;
        return FakeProcore.tooMany(5);
      }
      return realFetch(input, init);
    });
    expect((await limited.proposals.approve(id, demo.morgan, [])).outcome).toBe('try_again');
    expect(posts).toBe(1);
    expect(await find(id)).toMatchObject({ status: 'pending' });
  });

  it('a create that never reported back can be settled after two minutes', async () => {
    const { id } = await propose();
    await demo.vault.claim(id, demo.morgan.email, Date.now());
    expect(await proposals.resolve(id, false, demo.morgan)).toBe(false);
    vi.useFakeTimers({ now: Date.now() + 121_000, toFake: ['Date'] });
    expect(await proposals.resolve(id, false, demo.morgan)).toBe(true);
    expect((await find(id)).status).toBe('pending');
  });
});

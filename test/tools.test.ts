import { describe, expect, it } from 'vitest';
import { type DemoEnvironment, demoEnvironment } from '../demo/environment';
import { APARTMENTS, CLINIC, demoDay } from '../demo/fake-procore';
import { connectClient } from '../demo/mcp-client';
import type { Env, Person } from '../src/env';
import type { ToolCallLog } from '../src/log';
import { dateIn } from '../src/procore/client';

const setUp = async (overrides: Partial<Env> = {}, who: (demo: DemoEnvironment) => Person = (d) => d.jordan) => {
  const demo = await demoEnvironment(overrides);
  const log: ToolCallLog[] = [];
  return { demo, log, ...(await connectClient(demo, (entry) => log.push(entry), who(demo))) };
};
const note = { project_id: CLINIC, date: demoDay(0), comment: 'secret words' };

describe('tools for Claude', () => {
  it('offers reading and proposing, and nothing that writes to Procore', async () => {
    const { client } = await setUp();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      'list_projects', 'list_rfis', 'get_rfi', 'list_rfi_managers', 'list_submittals', 'get_submittal', 'get_daily_log',
      'propose_rfi', 'propose_daily_log_note', 'get_proposals',
    ]);
    expect(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name)).toEqual(['propose_rfi', 'propose_daily_log_note']);
  });

  it('logs who used which tool, never what they typed', async () => {
    const { log, call } = await setUp();
    await call('propose_daily_log_note', note);
    expect(log).toMatchObject([{ user: 'jordan@example.com', tool: 'propose_daily_log_note', outcome: 'ok' }]);
    expect(JSON.stringify(log)).not.toContain('secret words');
  });

  it("shows people only their own proposals, not a colleague's", async () => {
    const { demo, call } = await setUp();
    await call('propose_daily_log_note', note);
    const other = await connectClient(demo, undefined, demo.morgan);
    expect((await other.call('get_proposals')).data.proposals).toEqual([]);
    expect((await call('get_proposals')).data.proposals).toHaveLength(1);
  });
});

describe('projects', () => {
  it('pages through projects with a clear total', async () => {
    const { call } = await setUp();
    const first = (await call('list_projects', { limit: 1 })).data;
    expect(first).toMatchObject({ total: 2, page: 1, shown: 1, next_page: 2 });
    const last = (await call('list_projects', { limit: 1, page: 2 })).data;
    expect(last).toMatchObject({ total: 2, shown: 1 });
    expect(last).not.toHaveProperty('next_page');
  });

  it('stays inside the list of allowed projects', async () => {
    const { demo, call } = await setUp({ PROCORE_PROJECT_IDS: String(APARTMENTS) });
    expect((await call('list_projects')).data).toMatchObject({ total: 1, projects: [{ id: APARTMENTS }] });
    demo.procore.reads.length = 0;
    for (const [tool, args] of [
      ['list_rfis', {}], ['get_rfi', { rfi_id: 9001 }], ['list_rfi_managers', {}], ['list_submittals', {}], ['get_submittal', { submittal_id: 5001 }],
      ['get_daily_log', { date: demoDay(0) }], ['propose_daily_log_note', { date: demoDay(0), comment: 'x' }],
      ['propose_rfi', { subject: 'x', question: 'y', rfi_manager_id: 502 }],
    ] as const) {
      expect((await call(tool, { project_id: CLINIC, ...args })).error, tool).toMatch(/no project 70101/);
    }
    expect(demo.procore.reads).toEqual([]);
  });

  it('refuses a project that is not in the company', async () => {
    const { demo, call } = await setUp();
    expect((await call('list_rfis', { project_id: 12345 })).error).toMatch(/no project 12345/);
    expect(demo.procore.reads.filter((r) => r.includes('/rfis'))).toEqual([]);
  });

  it('refuses a list of projects it cannot read, rather than allowing all', async () => {
    const { call } = await setUp({ PROCORE_PROJECT_IDS: '70101; 70102' });
    expect((await call('list_projects')).error).toMatch(/PROCORE_PROJECT_IDS/);
  });

  it('uses the date at the job site', () => {
    const lateEvening = new Date('2026-12-18T05:00:00Z');
    expect(dateIn('US/Pacific', lateEvening)).toBe('2026-12-17');
    expect(dateIn('US/Eastern', lateEvening)).toBe('2026-12-18');
    expect(dateIn(undefined, lateEvening)).toBe('2026-12-18');
  });
});

describe('RFIs', () => {
  it('lists open RFIs by due date, with a link', async () => {
    const { call } = await setUp();
    const { data } = await call('list_rfis', { project_id: CLINIC });
    expect(data).toMatchObject({ project: 'Riverside Clinic Addition', today: demoDay(0), total: 2 });
    expect(data.rfis[0]).toMatchObject({
      number: '12', due: demoDay(-6), days_overdue: 6, waiting_on: ['Riley Testcase'], link: `https://sandbox.procore.com/${CLINIC}/project/rfi/show/9001`,
    });
    expect(data.rfis[1]).not.toHaveProperty('days_overdue');
  });

  it('asks Procore for overdue RFIs only when wanted, because the filter applies even as "false"', async () => {
    const { demo, call } = await setUp();
    expect((await call('list_rfis', { project_id: CLINIC, overdue: true })).data.total).toBe(1);
    expect((await call('list_rfis', { project_id: CLINIC, overdue: false, status: 'all' })).data.total).toBe(3);
    const reads = demo.procore.reads.filter((r) => /\/rfis\?/.test(r));
    expect(reads[0]).toContain('filters[overdue]=true');
    expect(reads[1]).not.toContain('overdue');
  });

  it('shows a question with its replies', async () => {
    const { call } = await setUp();
    const { data } = await call('get_rfi', { project_id: CLINIC, rfi_id: 9003 });
    expect(data.questions).toMatchObject([{ by: 'Jordan Sample', answers: [{ by: 'Riley Testcase', official: true, text: 'Use 3/4 inch.' }] }]);
    expect((await call('get_rfi', { project_id: CLINIC, rfi_id: 9001 })).data.schedule_impact_days).toBe('yes known: 3');
  });

  it("gives dates as they are at the project, not in UTC", async () => {
    const { demo, call } = await setUp();
    demo.procore.data.rfis[0].created_at = '2026-12-18T02:00:00Z'; // 6 pm on the 17th in Los Angeles
    expect((await call('get_rfi', { project_id: CLINIC, rfi_id: demo.procore.data.rfis[0].id })).data.created).toBe('2026-12-17');
  });

  it("uses each person's own access: a private RFI stays hidden from others", async () => {
    const jordan = await setUp();
    expect((await jordan.call('get_rfi', { project_id: CLINIC, rfi_id: 9004 })).error).toMatch(/no such record, or you have no access/);
    const morgan = await setUp({}, (d) => d.morgan);
    expect((await morgan.call('get_rfi', { project_id: CLINIC, rfi_id: 9004 })).data.private).toBe(true);
  });
});

describe('submittals', () => {
  it('lists open ones, whatever the company calls that status', async () => {
    const { call } = await setUp();
    const { data } = await call('list_submittals', { project_id: CLINIC });
    expect(data.submittals.map((s: { status: string }) => s.status)).toEqual(['In Review', 'Open']);
  });

  it('filters by due date', async () => {
    const { call } = await setUp();
    const list = async (args: object) =>
      (await call('list_submittals', { project_id: CLINIC, ...args })).data.submittals.map((s: { title: string }) => s.title);
    expect(await list({ overdue: true })).toEqual(['Panelboards']);
    expect(await list({ due_from: demoDay(0), due_to: demoDay(7) })).toEqual(['Door hardware']);
    expect(await list({ due_to: demoDay(7), status: 'all' })).toEqual(['Concrete mix design', 'Panelboards', 'Door hardware']);
  });

  it('goes through all pages for a due date, and says so when there are too many', async () => {
    const { demo, call } = await setUp();
    const { submittals } = demo.procore.data;
    const copies = (n: number) => Array.from({ length: n }, (_, i) => ({ ...submittals[1], id: 6000 + i, title: `Copy ${i}` }));
    submittals.push(...copies(250));
    expect((await call('list_submittals', { project_id: CLINIC, due_to: demoDay(3), limit: 100 })).data).toMatchObject({ total: 252, shown: 100, next_page: 2 });
    submittals.push(...copies(1000));
    expect((await call('list_submittals', { project_id: CLINIC, due_to: demoDay(3) })).data.incomplete).toMatch(/first 1000 of 1252/);
  });

  it('shows approvers and their responses', async () => {
    const { call } = await setUp();
    const { data } = await call('get_submittal', { project_id: CLINIC, submittal_id: 5001 });
    expect(data.approvers[1]).toMatchObject({ name: 'Riley Testcase', role: 'Approver', response: 'Pending', due: demoDay(-3) });
    expect(data.link).toBe(`https://sandbox.procore.com/${CLINIC}/project/submittal_logs/5001`);
  });
});

describe('daily logs', () => {
  it('collects the entries of one day and counts the kinds it does not show', async () => {
    const { demo, call } = await setUp();
    const { data } = await call('get_daily_log', { project_id: CLINIC, date: demoDay(-1) });
    expect(data).toMatchObject({ marked_complete: false, total_entries: 6, not_shown_here: { equipment_log: 1 } });
    expect(data.logs.manpower).toMatchObject({ total: 2, entries: [{ company: 'Example Electric', workers: 4, total_hours: '32.0' }, {}] });
    expect(data.logs.delivery.entries[0]).toMatchObject({ contents: 'Conduit and boxes' });
    expect(demo.procore.reads.some((r) => r.includes('visitor_logs'))).toBe(false); // nothing there, so not asked
  });

  it('handles a day without entries', async () => {
    const { call } = await setUp();
    expect((await call('get_daily_log', { project_id: APARTMENTS, date: demoDay(0) })).data).toMatchObject({ total_entries: 0, logs: {} });
    expect((await call('get_daily_log', { project_id: CLINIC, date: demoDay(-2) })).data.marked_complete).toBe(true);
  });
});

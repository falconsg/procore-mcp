/**
 * A small in-memory Procore for the demo and the tests: one made-up contractor,
 * two projects. It answers the same addresses as the documented API, with its field
 * names, paging headers, error bodies and rate limit headers, hides private RFIs
 * from people who are not on them, and can be told to misbehave. Dates move with
 * today, so something is always overdue.
 */
import type { Fetcher } from '../src/http';
import { dateIn } from '../src/procore/client';

export const DEMO_COMPANY = { id: 4021, name: 'Example Builders (demo)' };
export const CLINIC = 70101;
export const APARTMENTS = 70102;

type Row = Record<string, any>;

const LOGIN = 'https://login-sandbox.procore.com';
const API = 'https://sandbox.procore.com';
const ZONE = 'US/Pacific';

/** A date relative to today at the job site, YYYY-MM-DD. */
export const demoDay = (offset: number) =>
  new Date(Date.parse(`${dateIn(ZONE)}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

const person = (id: number, name: string, login: string) => ({ id, name, login });
export const PEOPLE = {
  jordan: person(501, 'Jordan Sample', 'jordan@example.com'), // project engineer
  morgan: person(502, 'Morgan Example', 'morgan@example.com'), // project manager
  casey: person(503, 'Casey Placeholder', 'casey@example.com'), // works for another company
};
const architect = person(601, 'Riley Testcase', 'riley@example.com');
const electrician = { id: 801, name: 'Example Electric' };
const concrete = { id: 802, name: 'Sample Concrete' };

const OPEN = { id: 11, name: 'Open', status: 'Open' };
const IN_REVIEW = { id: 12, name: 'In Review', status: 'Open' };
const CLOSED = { id: 13, name: 'Closed', status: 'Closed' };
const DRAFT = { id: 14, name: 'Draft', status: 'Draft' };

function rfi(id: number, number: string | null, projectId: number, subject: string, more: Row): Row {
  return {
    id, projectId, number, full_number: number, subject, status: 'open', draft: false, private: false, reference: null, drawing_number: null,
    created_at: `${demoDay(-14)}T16:00:00Z`, created_by: PEOPLE.jordan, rfi_manager: PEOPLE.morgan, assignees: [architect],
    ball_in_court: architect, ball_in_courts: [architect], received_from: null, responsible_contractor: null, current_revision: true,
    cost_impact: { status: null, value: null }, schedule_impact: { status: null, value: null }, questions: [], ...more,
  };
}
const question = (id: number, by: string, text: string, daysAgo: number, answers: Row[] = []): Row => ({
  id, question_date: `${demoDay(-daysAgo)}T16:00:00Z`, plain_text_body: text, rich_text_body: `<p>${text}</p>`, created_by: by, attachments: [], answers,
});
const answer = (id: number, by: string, text: string, daysAgo: number, official = false): Row => ({
  id, official, answer_date: `${demoDay(-daysAgo)}T18:00:00Z`, plain_text_body: text, rich_text_body: `<p>${text}</p>`, created_by: by, attachments: [],
});

function submittal(id: number, formatted_number: string, projectId: number, title: string, status: Row, due: number, more: Row = {}): Row {
  return {
    id, projectId, number: formatted_number.split('-').at(-1), formatted_number, title, revision: '0', status, type: { id: 1, name: 'Shop Drawing' },
    due_date: demoDay(due), ball_in_court: status.status === 'Open' ? [architect] : [], responsible_contractor: electrician, current_revision: true,
    submittal_manager: PEOPLE.morgan, description: '', specification_section: null, approvers: [], ...more,
  };
}

const seed = () => ({
  projects: [
    { id: CLINIC, name: 'Riverside Clinic Addition', project_number: '26-014', active: true, address: '100 Example Way', city: 'Sampleton', state_code: 'CA', time_zone: ZONE, project_stage: { id: 1, name: 'Course of Construction' }, start_date: demoDay(-150), completion_date: demoDay(220) },
    { id: APARTMENTS, name: 'Oak Street Apartments', project_number: '26-021', active: true, address: '200 Sample Street', city: 'Sampleton', state_code: 'CA', time_zone: ZONE, project_stage: { id: 1, name: 'Course of Construction' }, start_date: demoDay(-60), completion_date: demoDay(400) },
  ] as Row[],
  rfis: [
    rfi(9001, '12', CLINIC, 'Panel location conflicts with duct on level 2', {
      due_date: demoDay(-6),
      responsible_contractor: electrician,
      drawing_number: 'E-201',
      schedule_impact: { status: 'yes_known', value: 3 },
      questions: [
        question(1, 'Jordan Sample', 'Panel LP-2 on E-201 sits where M-201 shows a supply duct. Which one moves?', 13, [
          answer(1, 'Riley Testcase', 'Checking with the mechanical engineer. Please hold the rough-in at this wall.', 8),
        ]),
      ],
    }),
    rfi(9002, '13', CLINIC, 'Door hardware for exam rooms', {
      due_date: demoDay(4),
      questions: [question(2, 'Jordan Sample', 'The door schedule lists two hardware sets for exam rooms 4 to 9. Which one is correct?', 5)],
    }),
    rfi(9003, '9', CLINIC, 'Slab recess depth at the entry mat', {
      status: 'closed',
      due_date: demoDay(-20),
      ball_in_court: null,
      ball_in_courts: [],
      questions: [question(3, 'Jordan Sample', 'What recess depth do you want at the entry mat?', 30, [answer(2, 'Riley Testcase', 'Use 3/4 inch.', 24, true)])],
    }),
    rfi(9004, '14', CLINIC, 'Settlement terms for the change order claim', {
      private: true,
      due_date: demoDay(-1),
      visibleTo: [PEOPLE.morgan.id],
      questions: [question(4, 'Morgan Example', 'Confidential.', 3)],
    }),
    rfi(9101, '4', APARTMENTS, 'Footing step at grid line C', {
      due_date: demoDay(2),
      responsible_contractor: concrete,
      questions: [question(5, 'Jordan Sample', 'S-101 shows one step at grid C and the section shows two. Which is right?', 4)],
    }),
  ] as Row[],
  submittals: [
    submittal(5001, '26 24 16-1', CLINIC, 'Panelboards', IN_REVIEW, -3, {
      description: 'Panel schedules and shop drawings for LP-1 to LP-4.',
      specification_section: { id: 1, number: '26 24 16', description: 'Panelboards' },
      required_on_site_date: demoDay(45),
      approvers: [
        { id: 1, approver_type: 'Submitter', user: PEOPLE.jordan, response: { id: 1, name: 'Submitted' }, due_date: demoDay(-12), sent_date: demoDay(-14), returned_date: demoDay(-13), comment: null },
        { id: 2, approver_type: 'Approver', user: architect, response: { id: 2, name: 'Pending' }, due_date: demoDay(-3), sent_date: demoDay(-13), returned_date: null, comment: null },
      ],
    }),
    submittal(5002, '08 71 00-1', CLINIC, 'Door hardware', OPEN, 3),
    submittal(5003, '03 30 00-1', CLINIC, 'Concrete mix design', CLOSED, -40, { responsible_contractor: concrete }),
    submittal(5004, '09 65 00-1', CLINIC, 'Resilient flooring samples', DRAFT, 12, { responsible_contractor: null }),
    submittal(5101, '03 20 00-1', APARTMENTS, 'Reinforcing steel', IN_REVIEW, 5, { responsible_contractor: concrete }),
  ] as Row[],
  logs: {
    weather_logs: [{ id: 1, projectId: CLINIC, date: demoDay(-1), sky: 'Cloudy', temperature: '58', precipitation: '0.1 in', wind: 'Light', comments: '', created_by: PEOPLE.jordan }],
    manpower_logs: [
      { id: 2, projectId: CLINIC, date: demoDay(-1), num_workers: 4, num_hours: '8.0', man_hours: '32.0', vendor: electrician, notes: 'Rough-in, level 1', status: 'approved', created_by: PEOPLE.jordan },
      { id: 3, projectId: CLINIC, date: demoDay(-1), num_workers: 6, num_hours: '8.0', man_hours: '48.0', vendor: concrete, notes: 'Pour at the entry', status: 'approved', created_by: PEOPLE.jordan },
    ],
    notes_logs: [{ id: 4, projectId: CLINIC, date: demoDay(-1), comment: 'Duct delivery moved to next week.', is_issue_day: false, status: 'approved', created_by: PEOPLE.morgan }],
    delivery_logs: [{ id: 5, projectId: CLINIC, date: demoDay(-1), contents: 'Conduit and boxes', delivery_from: 'Sample Supply', status: 'approved', created_by: PEOPLE.jordan }],
    equipment_logs: [{ id: 6, projectId: CLINIC, date: demoDay(-1), created_by: PEOPLE.jordan }],
  } as Record<string, Row[]>,
  completedDays: [`${CLINIC}:${demoDay(-2)}`],
});

const fail = (status: number, message: string, headers: Record<string, string> = {}) =>
  Response.json({ code: status, message, fields: '', reason: '', error: null }, { status, headers });

export type Misbehavior =
  /** Saves the record, then the connection drops before the answer arrives. */
  | 'saved_but_no_answer'
  /** The connection drops and nothing was saved. */
  | 'not_saved_no_answer'
  /** Saves something other than what was sent. */
  | 'saves_wrong_text'
  | 'refuses';

export class FakeProcore {
  readonly data = seed();
  /** Every create request that reached Procore, with who sent it. */
  readonly creates: { path: string; by: string; body: Row }[] = [];
  /** Every read, as path and query. */
  readonly reads: string[] = [];
  tokenRequests = 0;
  revoked = 0;
  /** How to treat the next create request. */
  nextCreate: Misbehavior | null = null;
  /** Answers to give before the real ones, e.g. "too many requests". */
  readonly interruptions: Response[] = [];
  /** People whose daily log entries need approval inside Procore. */
  readonly collaborators = new Set<number>();
  private nextId = 9500;
  private readonly access = new Map<string, { who: Row; expires: number }>();
  private readonly refreshTokens = new Map<string, Row>();

  /** "Too many requests", with Procore's headers: the limit resets in `seconds`. */
  static tooMany(seconds: number): Response {
    const now = Math.floor(Date.now() / 1000);
    return fail(429, 'You have surpassed the max number of requests', {
      Date: new Date(now * 1000).toUTCString(),
      'X-Rate-Limit-Limit': '100',
      'X-Rate-Limit-Remaining': '0',
      'X-Rate-Limit-Reset': String(now + seconds),
    });
  }

  readonly fetch: Fetcher = async (input, init = {}) => {
    const url = new URL(input);
    if (url.origin === LOGIN) return this.login(url, new URLSearchParams(String(init.body)));
    if (url.origin !== API) throw new Error(`Unexpected request in the demo: ${url.origin}${url.pathname}`);

    const headers = new Headers(init.headers);
    const session = this.access.get(headers.get('Authorization')?.replace('Bearer ', '') ?? '');
    if (!session || session.expires <= Date.now()) return fail(401, 'The access token is expired or invalid');
    const who = session.who;

    if (url.pathname === '/rest/v1.0/me') return Response.json({ id: who.id, login: who.login, name: who.name });
    if (url.pathname === '/rest/v1.0/companies') {
      return this.page(url, [who.id === PEOPLE.casey.id ? { id: 9999, name: 'Another Company' } : DEMO_COMPANY]);
    }
    if (headers.get('Procore-Company-Id') !== String(DEMO_COMPANY.id)) return fail(403, 'App is not connected to this company');
    const interruption = this.interruptions.shift();
    if (interruption) return interruption;
    if (init.method === 'POST') return this.create(url.pathname, who, JSON.parse(String(init.body)));
    this.reads.push(url.pathname.replace('/rest', '') + decodeURIComponent(url.search));
    return this.read(url, who);
  };

  private login(url: URL, form: URLSearchParams): Response {
    if (url.pathname === '/oauth/revoke') {
      this.revoked += 1;
      this.access.delete(form.get('token') ?? '');
      return Response.json({});
    }
    this.tokenRequests += 1;
    const refresh = form.get('refresh_token') ?? '';
    // In the demo, the one-time code is simply the name of the person signing in.
    const who = form.get('grant_type') === 'refresh_token' ? this.refreshTokens.get(refresh) : PEOPLE[form.get('code') as keyof typeof PEOPLE];
    if (!who) return Response.json({ error: 'invalid_grant', error_description: 'The provided authorization grant is invalid' }, { status: 401 });
    this.refreshTokens.delete(refresh); // each one works once
    const access_token = `demo-access-${this.tokenRequests}`;
    const refresh_token = `demo-refresh-${this.tokenRequests}`;
    this.access.set(access_token, { who, expires: Date.now() + 5_400_000 });
    this.refreshTokens.set(refresh_token, who);
    return Response.json({ access_token, token_type: 'bearer', expires_in: 5400, refresh_token, created_at: Math.floor(Date.now() / 1000) });
  }

  private page(url: URL, rows: Row[]): Response {
    const page = Number(url.searchParams.get('page') ?? 1);
    const perPage = Number(url.searchParams.get('per_page') ?? 100);
    const last = Math.max(1, Math.ceil(rows.length / perPage));
    const link = (to: number, rel: string) => `<${url.origin}${url.pathname}?page=${to}&per_page=${perPage}>; rel="${rel}"`;
    return Response.json(
      rows.slice((page - 1) * perPage, page * perPage).map(({ projectId: _p, visibleTo: _v, ...row }) => row),
      {
        headers: {
          Total: String(rows.length),
          'Per-Page': String(perPage),
          Link: [link(1, 'first'), link(last, 'last'), ...(page < last ? [link(page + 1, 'next')] : [])].join(', '),
        },
      },
    );
  }

  private read(url: URL, who: Row): Response {
    const q = url.searchParams;
    const path = url.pathname.replace('/rest/', '');
    const contains = (value: string, wanted: string | null) => !wanted || value.toLowerCase().includes(wanted.toLowerCase());

    if (path === 'v1.1/projects') {
      const ids = q.getAll('filters[id][]').map(Number);
      const status = q.get('filters[by_status]');
      return this.page(
        url,
        this.data.projects.filter(
          (p) => (!ids.length || ids.includes(p.id)) && contains(p.name, q.get('filters[name]')) && (status === 'All' || p.active === (status !== 'Inactive')),
        ),
      );
    }
    if (path === `v1.0/companies/${DEMO_COMPANY.id}/submittal_statuses`) return this.page(url, [OPEN, IN_REVIEW, CLOSED, DRAFT]);

    const match = /^(v1\.[01])\/projects\/(\d+)\/(.+)$/.exec(path);
    const projectId = Number(match?.[2]);
    if (!match || !this.data.projects.some((p) => p.id === projectId)) return fail(404, 'Not found');
    const [, version, , rest] = match;
    const here = (rows: Row[]) => rows.filter((r) => r.projectId === projectId);

    const rfis = here(this.data.rfis).filter((r) => !r.visibleTo || r.visibleTo.includes(who.id));
    if (rest === 'rfis/potential_rfi_managers') {
      const ids = q.getAll('filters[id][]').map(Number);
      return this.page(url, [PEOPLE.jordan, PEOPLE.morgan].filter((p) => (!ids.length || ids.includes(p.id)) && contains(p.name, q.get('filters[query]'))));
    }
    if (rest === 'rfis') {
      const key = q.get('sort[attribute]') === 'due_date' ? 'due_date' : 'created_at';
      const sign = q.get('sort[direction]') === 'desc' ? -1 : 1;
      const rows = rfis
        .filter((r) => !q.has('filters[status]') || r.status === q.get('filters[status]'))
        .filter((r) => !q.has('filters[overdue]') || (r.status === 'open' && r.due_date < dateIn(ZONE))) // presence alone, like the real one
        .filter((r) => contains(`${r.subject} ${r.number}`, q.get('search')))
        .sort((a, b) => sign * String(a[key]).localeCompare(String(b[key])));
      return this.page(url, rows.map(({ questions: _q, ...r }) => r));
    }
    const one = /^(rfis|submittals|notes_logs)\/(\d+)$/.exec(rest);
    if (one) {
      const source = { rfis, submittals: here(this.data.submittals), notes_logs: here(this.data.logs.notes_logs) }[one[1]]!;
      const found = source.find((r) => r.id === Number(one[2]));
      if (!found) return fail(404, 'Not found');
      const { projectId: _p, visibleTo: _v, ...row } = found;
      return Response.json(row);
    }
    if (rest === 'submittals' && version === 'v1.1') {
      const statuses = q.getAll('filters[status_id][]').map(Number);
      const rows = here(this.data.submittals)
        .filter((s) => (!statuses.length || statuses.includes(s.status.id)) && contains(s.title, q.get('filters[query]')))
        .sort((a, b) => a.due_date.localeCompare(b.due_date));
      return this.page(url, rows);
    }
    const date = q.get('log_date') ?? dateIn(ZONE);
    // Only approved entries unless asked for more, like the real one.
    const onDay = (rows: Row[]) => here(rows).filter((r) => r.date === date && (r.status !== 'pending' || q.get('filters[status]') === 'all'));
    if (rest === 'daily_logs/counts') {
      return this.page(url, Object.entries(this.data.logs).map(([name, rows], position) => ({ module_name: name.replace(/s$/, ''), count: onDay(rows).length, position })));
    }
    if (rest === 'daily_log_headers') {
      return Response.json({ id: 1, log_date: date, completed: this.data.completedDays.includes(`${projectId}:${date}`), distributed: false });
    }
    const log = this.data.logs[rest.replace('daily_logs/', '')];
    return log ? this.page(url, onDay(log)) : fail(404, 'Not found');
  }

  private create(path: string, who: Row, body: Row): Response {
    const behavior = this.nextCreate;
    this.nextCreate = null;
    this.creates.push({ path, by: who.login, body });
    if (behavior === 'refuses') return fail(422, 'The record is not valid');
    if (behavior === 'not_saved_no_answer') throw new Error('connection lost');

    const match = /^\/rest\/v1\.0\/projects\/(\d+)\/(rfis|notes_logs)$/.exec(path);
    if (!match) return fail(404, 'Not found');
    const projectId = Number(match[1]);
    const id = this.nextId++;
    const changed = (text: string) => (behavior === 'saves_wrong_text' ? `${text} (changed)` : text);
    let saved: Row;
    if (match[2] === 'rfis') {
      const { rfi: input } = body;
      const manager = Object.values(PEOPLE).find((p) => p.id === input.rfi_manager_id);
      if (!input.subject || !input.question?.body || !manager) return fail(400, 'subject, question and rfi_manager_id are required');
      saved = rfi(id, null, projectId, input.subject, {
        status: input.draft ? 'draft' : 'open',
        draft: input.draft === true,
        reference: input.reference ?? null,
        drawing_number: input.drawing_number ?? null,
        rfi_manager: manager,
        created_at: new Date().toISOString(),
        created_by: who,
        assignees: [],
        ball_in_court: null,
        ball_in_courts: [],
        due_date: null,
        questions: [question(id, String(who.name), changed(input.question.body), 0)],
      });
      this.data.rfis.push(saved);
    } else {
      const { notes_log: input } = body;
      saved = { id, projectId, date: input.date, comment: changed(input.comment), is_issue_day: input.is_issue_day === true, created_by: who, status: this.collaborators.has(who.id) ? 'pending' : 'approved' };
      this.data.logs.notes_logs.push(saved);
    }
    if (behavior === 'saved_but_no_answer') throw new Error('connection lost');
    const { projectId: _p, ...answerBody } = saved;
    return Response.json(answerBody, { status: 201 });
  }
}

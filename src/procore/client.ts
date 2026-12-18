/**
 * What this server reads from Procore and the two records it can create, as one
 * signed-in person. Answers are cut down to what a person would ask about.
 *
 * Reference pages: https://developers.procore.com/reference/rest/ + rfis,
 * submittals, projects, notes-logs, daily-log-headers
 */
import { ProcoreApi, type Params, type Row } from './api';
import { allowedProjects, companyId, links, type ProcoreConfig } from './environment';
import { badInput, ProcoreError } from './errors';

export const RECORD_STATUSES = ['open', 'closed', 'draft', 'all'] as const;
export type RecordStatus = (typeof RECORD_STATUSES)[number];

export interface Paging {
  page: number;
  limit: number;
}

export interface Project {
  id: number;
  name: string;
  timeZone: string;
  /** Today's date where the project is, YYYY-MM-DD. */
  today: string;
}

const MAX_TEXT = 4000;
const DAY_MS = 86_400_000;

const cut = (value: unknown): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)} [cut here; open the record in Procore for the rest]` : text;
};
const day = (value: unknown): string | null => (/^\d{4}-\d{2}-\d{2}/.test(String(value ?? '')) ? String(value).slice(0, 10) : null);
const name = (value: unknown): string | null => (value as Row | null)?.name ?? null;
const names = (value: unknown): string[] => (Array.isArray(value) ? value.map(name).filter((n): n is string => !!n) : []);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
/** Leave out what is empty, so long lists stay short. */
const compact = <T extends Row>(row: T): Partial<T> =>
  Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length))) as Partial<T>;

/** The date in a project's own time zone, now or at a given moment. "Overdue" depends on it. */
export function dateIn(timeZone: unknown, moment = new Date()): string {
  const format = (zone: string) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(moment);
  try {
    return format(String(timeZone));
  } catch {
    return format('UTC');
  }
}

/** The local date of one of Procore's UTC times, such as created_at. Due dates are plain dates and need no conversion. */
const localDay = (value: unknown, { timeZone }: Project): string | null =>
  Number.isNaN(Date.parse(String(value ?? ''))) ? null : dateIn(timeZone, new Date(String(value)));

/** The kinds of daily log entries we show in full, by Procore's path, with the fields worth reading. */
const LOGS: Record<string, { path: string; fields: (row: Row) => Row }> = {
  weather: {
    path: 'v1.1/projects/:id/daily_logs/weather_logs',
    fields: (r) => ({ sky: r.sky, temperature: r.temperature, precipitation: r.precipitation, wind: r.wind, ground: r.ground, comments: cut(r.comments) }),
  },
  manpower: {
    path: 'v1.0/projects/:id/manpower_logs',
    fields: (r) => ({ company: name(r.vendor) ?? name(r.contact), workers: r.num_workers, hours_each: r.num_hours, total_hours: r.man_hours, notes: cut(r.notes) }),
  },
  note: {
    path: 'v1.0/projects/:id/notes_logs',
    fields: (r) => ({ comment: cut(r.comment), flagged_as_issue: r.is_issue_day || null }),
  },
  delay: {
    path: 'v1.0/projects/:id/delay_logs',
    fields: (r) => ({ type: r.delay_type, duration: r.duration, comments: cut(r.comments) }),
  },
  delivery: {
    path: 'v1.0/projects/:id/delivery_logs',
    fields: (r) => ({ from: r.delivery_from, contents: cut(r.contents), comments: cut(r.comments) }),
  },
  visitor: {
    path: 'v1.0/projects/:id/visitor_logs',
    fields: (r) => ({ visitor: r.subject, details: cut(r.details) }),
  },
  inspection: {
    path: 'v1.0/projects/:id/inspection_logs',
    fields: (r) => ({ type: r.inspection_type, by: r.inspecting_entity, inspector: r.inspector_name, area: r.area, comments: cut(r.comments) }),
  },
  safety_violation: {
    path: 'v1.0/projects/:id/safety_violation_logs',
    fields: (r) => ({ subject: r.subject, issued_to: r.issued_to, notice: r.safety_notice, comments: cut(r.comments) }),
  },
  accident: {
    path: 'v1.0/projects/:id/accident_logs',
    fields: (r) => ({ person: r.involved_name, company: r.involved_company, comments: cut(r.comments) }),
  },
};
/** "manpower_log", "manpower_logs" and "deliveries" to the names above. Procore documents only one example. */
const logKind = (moduleName: string) =>
  moduleName.toLowerCase().replace(/_?logs?$/, '').replace(/ies$/, 'y').replace(/s$/, '');

export class ProcoreClient {
  private readonly known = new Map<number, Project>();

  constructor(
    private readonly config: ProcoreConfig,
    private readonly api: ProcoreApi,
  ) {}

  /** Where to open a created record in Procore. A note has no page of its own, so that is the daily log. */
  linkTo(kind: 'rfi' | 'note', projectId: number, id: string): string {
    return kind === 'rfi' ? links.rfi(this.config, projectId, id) : links.dailyLog(this.config, projectId);
  }

  // Projects

  async projects(options: { search?: string; includeInactive: boolean } & Paging) {
    const { rows, total, hasMore } = await this.api.list(
      '/rest/v1.1/projects',
      this.projectFilter({ 'filters[by_status]': options.includeInactive ? 'All' : 'Active', 'filters[name]': options.search, sort: 'name' }),
      options.page,
      options.limit,
    );
    const projects = rows
      .filter((r) => this.isAllowed(r.id))
      .map((r) =>
        compact({
          id: r.id,
          name: r.name,
          number: r.project_number,
          active: r.active,
          stage: name(r.project_stage),
          address: [r.address, r.city, r.state_code].filter(Boolean).join(', '),
          start: day(r.start_date),
          completion: day(r.completion_date),
        }),
      );
    return { ...pageInfo(total, options, projects.length, hasMore), projects };
  }

  /**
   * One project, looked up inside the configured company. Every call that names a
   * project goes through here, so a project of another company or one that is not
   * on this server's list is refused before anything else is read or created.
   */
  async project(id: number): Promise<Project> {
    const before = this.known.get(id);
    if (before) return before;
    const refuse = () => new ProcoreError('no_project', `There is no project ${id} that you can use here`, true);
    if (!this.isAllowed(id)) throw refuse();
    const { rows } = await this.api.list('/rest/v1.1/projects', { ...this.companyOnly(), 'filters[by_status]': 'All', 'filters[id]': [id] }, 1, 10);
    const row = rows.find((r) => r.id === id);
    if (!row) throw refuse();
    const project = { id, name: String(row.name), timeZone: String(row.time_zone), today: dateIn(row.time_zone) };
    this.known.set(id, project);
    return project;
  }

  private companyOnly = (): Params => ({ company_id: companyId(this.config) });

  private projectFilter(params: Params): Params {
    const allowed = allowedProjects(this.config);
    return { ...this.companyOnly(), ...params, ...(allowed ? { 'filters[id]': allowed } : {}) };
  }

  private isAllowed(id: number): boolean {
    const allowed = allowedProjects(this.config);
    return !allowed || allowed.includes(id);
  }

  // RFIs

  async rfis(projectId: number, options: { status: RecordStatus; overdue: boolean; search?: string } & Paging) {
    const project = await this.project(projectId);
    const byDueDate = options.overdue || options.status === 'open';
    const { rows, total, hasMore } = await this.api.list(
      `/rest/v1.0/projects/${projectId}/rfis`,
      {
        'filters[status]': options.status === 'all' ? undefined : options.status,
        // Procore applies this filter whenever it is present, even as "false".
        'filters[overdue]': options.overdue || undefined,
        'filters[current_revision]': true,
        search: options.search,
        'sort[attribute]': byDueDate ? 'due_date' : 'date_created',
        'sort[direction]': byDueDate ? 'asc' : 'desc',
      },
      options.page,
      options.limit,
    );
    return {
      project: project.name,
      today: project.today,
      ...pageInfo(total, options, rows.length, hasMore),
      rfis: rows.map((r) => this.rfiRow(project, r)),
    };
  }

  private rfiRow(project: Project, r: Row) {
    return compact({
      id: r.id,
      number: r.full_number ?? r.number,
      subject: r.subject,
      status: r.status,
      ...due(day(r.due_date), r.status === 'open', project.today),
      waiting_on: names(r.ball_in_courts?.length ? r.ball_in_courts : [r.ball_in_court]),
      rfi_manager: name(r.rfi_manager),
      responsible_contractor: name(r.responsible_contractor),
      private: r.private || null,
      link: links.rfi(this.config, project.id, r.id),
    });
  }

  async rfi(projectId: number, id: number) {
    const project = await this.project(projectId);
    const r = await this.api.get(`/rest/v1.0/projects/${projectId}/rfis/${id}`);
    const files = (list: unknown) => (Array.isArray(list) ? list.map((f) => f?.name ?? f?.filename).filter(Boolean) : []);
    return {
      project: project.name,
      today: project.today,
      ...this.rfiRow(project, r),
      ...compact({
        created: localDay(r.created_at, project),
        created_by: name(r.created_by),
        received_from: name(r.received_from),
        assignees: names(r.assignees),
        reference: r.reference,
        drawing_number: r.drawing_number,
        specification_section: [r.specification_section?.number, r.specification_section?.description].filter(Boolean).join(' '),
        location: name(r.location),
        cost_impact: impact(r.cost_impact),
        schedule_impact_days: impact(r.schedule_impact),
      }),
      questions: (r.questions ?? []).map((q: Row) => ({
        ...compact({ asked: localDay(q.question_date, project), by: q.created_by, text: cut(q.plain_text_body), files: files(q.attachments) }),
        answers: (q.answers ?? []).map((a: Row) =>
          compact({ answered: localDay(a.answer_date, project), by: a.created_by, official: a.official, text: cut(a.plain_text_body), files: files(a.attachments) }),
        ),
      })),
    };
  }

  async rfiManagers(projectId: number, options: { search?: string } & Paging) {
    const project = await this.project(projectId);
    const { rows, total, hasMore } = await this.api.list(
      `/rest/v1.0/projects/${projectId}/rfis/potential_rfi_managers`,
      { 'filters[query]': options.search },
      options.page,
      options.limit,
    );
    return { project: project.name, ...pageInfo(total, options, rows.length, hasMore), people: rows.map((r) => ({ id: r.id, name: r.name })) };
  }

  /** The name of someone who can be RFI Manager on this project. */
  async rfiManagerName(projectId: number, id: number): Promise<string> {
    const { rows } = await this.api.list(`/rest/v1.0/projects/${projectId}/rfis/potential_rfi_managers`, { 'filters[id]': [id] }, 1, 100);
    const person = rows.find((r) => r.id === id);
    if (!person) throw badInput(`Person ${id} cannot be RFI Manager on this project`);
    return String(person.name);
  }

  /** RFIs found by Procore's own search for this subject. */
  async searchRfis(projectId: number, subject: string) {
    return this.api.listAll(`/rest/v1.0/projects/${projectId}/rfis`, { search: subject }, 3);
  }

  /** Always a draft: it has no number and goes to nobody until a person opens it in Procore. */
  async createDraftRfi(projectId: number, rfi: { subject: string; question: string; managerId: number; drawingNumber: string | null; reference: string }) {
    return this.api.create(`/rest/v1.0/projects/${projectId}/rfis`, {
      rfi: {
        draft: true,
        subject: rfi.subject,
        question: { body: rfi.question },
        rfi_manager_id: rfi.managerId,
        reference: rfi.reference,
        ...(rfi.drawingNumber ? { drawing_number: rfi.drawingNumber } : {}),
      },
    });
  }

  async rawRfi(projectId: number, id: number): Promise<Row> {
    return this.api.get(`/rest/v1.0/projects/${projectId}/rfis/${id}`);
  }

  // Submittals

  async submittals(
    projectId: number,
    options: { status: RecordStatus; overdue: boolean; dueFrom?: string; dueTo?: string; search?: string } & Paging,
  ) {
    const project = await this.project(projectId);
    const path = `/rest/v1.1/projects/${projectId}/submittals`;
    const params: Params = { 'filters[current_revision]': true, 'filters[query]': options.search, sort: 'due_date' };
    const status = options.overdue ? 'open' : options.status;
    const info = { project: project.name, today: project.today };
    if (status !== 'all') {
      const ids = await this.submittalStatusIds(status);
      if (!ids.length) return { ...info, ...pageInfo(0, options, 0, false), submittals: [] };
      params['filters[status_id]'] = ids;
    }
    const show = (rows: Row[]) => rows.map((r) => this.submittalRow(project, r));
    if (!options.overdue && !options.dueFrom && !options.dueTo) {
      const { rows, total, hasMore } = await this.api.list(path, params, options.page, options.limit);
      return { ...info, ...pageInfo(total, options, rows.length, hasMore), submittals: show(rows) };
    }

    // Procore can sort submittals by due date but not filter by it, so go through them here.
    const all = await this.api.listAll(path, params);
    const matches = all.rows
      .filter((r) => {
        const date = day(r.due_date);
        if (!date || (options.overdue && date >= project.today)) return false;
        return (!options.dueFrom || date >= options.dueFrom) && (!options.dueTo || date <= options.dueTo);
      })
      .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
    const start = (options.page - 1) * options.limit;
    const rows = matches.slice(start, start + options.limit);
    return {
      ...info,
      ...pageInfo(matches.length, options, rows.length, start + rows.length < matches.length),
      ...(all.complete ? {} : { incomplete: `Only the first ${all.rows.length} of ${all.total} submittals were checked, so there may be more. Narrow it down with search` }),
      submittals: show(rows),
    };
  }

  private submittalRow(project: Project, r: Row) {
    return compact({
      id: r.id,
      number: r.formatted_number ?? r.number,
      revision: r.revision,
      title: r.title,
      status: r.status?.name,
      type: name(r.type),
      ...due(day(r.due_date), r.status?.status === 'Open', project.today),
      waiting_on: names(r.ball_in_court),
      responsible_contractor: name(r.responsible_contractor),
      link: links.submittal(this.config, project.id, r.id),
    });
  }

  async submittal(projectId: number, id: number) {
    const project = await this.project(projectId);
    const r = await this.api.get(`/rest/v1.1/projects/${projectId}/submittals/${id}`);
    return {
      project: project.name,
      today: project.today,
      ...this.submittalRow(project, r),
      ...compact({
        description: cut(r.description),
        specification_section: [r.specification_section?.number, r.specification_section?.description].filter(Boolean).join(' '),
        submittal_manager: name(r.submittal_manager),
        received_from: name(r.received_from),
        submit_by: day(r.submit_by),
        required_on_site: day(r.required_on_site_date),
      }),
      approvers: (r.approvers ?? []).map((a: Row) =>
        compact({
          name: name(a.user),
          role: a.approver_type,
          response: name(a.response),
          due: day(a.due_date),
          sent: day(a.sent_date),
          returned: day(a.returned_date),
          comment: cut(a.comment),
        }),
      ),
    };
  }

  /** Each company names its own statuses; every one belongs to Open, Closed or Draft. */
  private async submittalStatusIds(status: Exclude<RecordStatus, 'all'>): Promise<number[]> {
    const { rows } = await this.api.listAll(`/rest/v1.0/companies/${companyId(this.config)}/submittal_statuses`);
    return rows.filter((r) => String(r.status).toLowerCase() === status).map((r) => r.id);
  }

  // Daily logs

  async dailyLog(projectId: number, date: string) {
    const project = await this.project(projectId);
    const [counts, header] = await Promise.all([
      this.api.listAll(`/rest/v1.1/projects/${projectId}/daily_logs/counts`, { log_date: date }),
      this.dailyLogHeader(projectId, date),
    ]);
    const filled = counts.rows.filter((r) => r.count > 0);
    const shown = filled.filter((r) => LOGS[logKind(r.module_name)]);
    const others = filled.filter((r) => !LOGS[logKind(r.module_name)]);
    const entries = await Promise.all(
      shown.map(async (r) => {
        const kind = logKind(r.module_name);
        const log = LOGS[kind];
        const { rows, total } = await this.api.list(`/rest/${log.path.replace(':id', String(projectId))}`, { log_date: date }, 1, 50);
        return [
          kind,
          {
            total,
            entries: rows.map((row) =>
              compact({ ...log.fields(row), location: name(row.location), status: row.status, by: name(row.created_by) }),
            ),
          },
        ] as const;
      }),
    );
    return {
      project: project.name,
      date,
      marked_complete: header?.completed === true,
      total_entries: filled.reduce((sum, r) => sum + r.count, 0),
      logs: Object.fromEntries(entries),
      ...(others.length ? { not_shown_here: Object.fromEntries(others.map((r) => [r.module_name, r.count])) } : {}),
      link: links.dailyLog(this.config, projectId),
    };
  }

  async isDayComplete(projectId: number, date: string): Promise<boolean> {
    return (await this.dailyLogHeader(projectId, date))?.completed === true;
  }

  private async dailyLogHeader(projectId: number, date: string): Promise<Row | null> {
    try {
      return await this.api.get(`/rest/v1.0/projects/${projectId}/daily_log_headers`, { log_date: date });
    } catch (error) {
      if (error instanceof ProcoreError && error.code === 'not_found') return null; // nothing logged that day yet
      throw error;
    }
  }

  /** Also asks for notes that are still pending, which Procore leaves out otherwise. */
  async notes(projectId: number, date: string) {
    return this.api.listAll(`/rest/v1.0/projects/${projectId}/notes_logs`, { log_date: date, 'filters[status]': 'all' }, 3);
  }

  async createNote(projectId: number, note: { date: string; comment: string; isIssue: boolean }): Promise<Row> {
    return this.api.create(`/rest/v1.0/projects/${projectId}/notes_logs`, {
      notes_log: { date: note.date, comment: note.comment, is_issue_day: note.isIssue },
    });
  }

  async rawNote(projectId: number, id: number): Promise<Row> {
    return this.api.get(`/rest/v1.0/projects/${projectId}/notes_logs/${id}`);
  }
}

function pageInfo(total: number, { page, limit }: Paging, shown: number, hasMore: boolean) {
  return { total, page, per_page: limit, shown, ...(hasMore ? { next_page: page + 1 } : {}) };
}

function due(date: string | null, isOpen: boolean, today: string) {
  return { due: date, ...(isOpen && date && date < today ? { days_overdue: daysBetween(date, today) } : {}) };
}

function impact(value: Row | null | undefined): string | null {
  if (!value?.status) return null;
  const status = String(value.status).replaceAll('_', ' ');
  return value.value === null || value.value === undefined || value.value === '' ? status : `${status}: ${value.value}`;
}

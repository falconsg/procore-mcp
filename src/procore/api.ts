/**
 * Plain HTTP to Procore's REST API for one signed-in person: the company header,
 * paging headers, rate limits and error answers.
 *
 *   https://developers.procore.com/documentation/pagination
 *   https://developers.procore.com/documentation/rate-limit-handling
 *   https://developers.procore.com/documentation/error-reference
 */
import type { Person } from '../env';
import { type Fetcher, limitedJson } from '../http';
import type { Vault } from '../vault/store';
import { getAccessToken } from './connection';
import { companyId, hosts, type ProcoreConfig } from './environment';
import { ProcoreError } from './errors';

export type Params = Record<string, string | number | boolean | number[] | undefined>;
export type Row = Record<string, any>;

export interface Page {
  rows: Row[];
  /** Procore's `Total` header: how many records match in all. */
  total: number;
  hasMore: boolean;
}

const MAX_BYTES = 5_000_000;
/** Procore's short limit covers 10 seconds. A wait up to that long is worth sitting out; an hourly one is not. */
const SHORT_WAIT_MS = 11_000;
const MAX_TRIES = 3;

const pauseFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ProcoreApi {
  constructor(
    private readonly config: ProcoreConfig,
    private readonly vault: Vault,
    private readonly person: Person,
    private readonly fetcher: Fetcher,
    private readonly sleep: (ms: number) => Promise<void> = pauseFor,
  ) {}

  async get(path: string, params: Params = {}): Promise<Row> {
    return limitedJson(await this.send('GET', path, params), MAX_BYTES);
  }

  async list(path: string, params: Params, page: number, perPage: number): Promise<Page> {
    const response = await this.send('GET', path, { ...params, page, per_page: perPage });
    const rows = await limitedJson(response, MAX_BYTES);
    if (!Array.isArray(rows)) throw new ProcoreError('procore_error', 'Procore sent an unexpected answer');
    const total = Number(response.headers.get('Total') ?? Number.NaN);
    const hasMore = /rel="?next"?/.test(response.headers.get('Link') ?? '');
    return { rows, total: Number.isSafeInteger(total) ? total : (page - 1) * perPage + rows.length, hasMore };
  }

  /** Up to `maxPages` pages of 100. `complete` is false when there was more. */
  async listAll(path: string, params: Params = {}, maxPages = 10): Promise<{ rows: Row[]; total: number; complete: boolean }> {
    const rows: Row[] = [];
    for (let page = 1; ; page++) {
      const next = await this.list(path, params, page, 100);
      rows.push(...next.rows);
      if (!next.hasMore || page >= maxPages) return { rows, total: next.total, complete: !next.hasMore };
    }
  }

  /** Create a record. Sent once: Procore has no way to mark a repeat as the same request. */
  async create(path: string, body: object): Promise<Row> {
    return limitedJson(await this.send('POST', path, {}, body), MAX_BYTES);
  }

  private async send(method: 'GET' | 'POST', path: string, params: Params, body?: object): Promise<Response> {
    const url = new URL(path, hosts(this.config).api);
    for (const [name, value] of Object.entries(params)) {
      if (Array.isArray(value)) for (const entry of value) url.searchParams.append(`${name}[]`, String(entry));
      else if (value !== undefined) url.searchParams.set(name, String(value));
    }

    for (let attempt = 1; ; attempt++) {
      const mayWait = method === 'GET' && attempt < MAX_TRIES;
      await this.sitOut((await this.vault.pausedUntil(this.person.key)) - Date.now(), true);
      const token = await getAccessToken(this.config, this.vault, this.person.key, this.fetcher);
      let response: Response;
      try {
        response = await this.fetcher(url.href, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'Procore-Company-Id': companyId(this.config),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          redirect: 'manual',
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        throw new ProcoreError('no_answer', 'Procore did not answer', method === 'GET');
      }
      const wait = waitAfter(response);
      if (wait > 0 && response.status !== 503) await this.vault.pause(this.person.key, Date.now() + wait);
      if (response.ok) return response;
      // Only reads are repeated. A 429 was never carried out, but the person can simply approve again.
      if (response.status === 429) {
        await this.sitOut(wait, mayWait);
        continue;
      }
      if (response.status === 503 && mayWait && wait <= SHORT_WAIT_MS) {
        await this.sleep(wait);
        continue;
      }
      throw await refusal(response, method);
    }
  }

  /** Wait if that is short and allowed; otherwise say how long it will take. */
  private async sitOut(ms: number, allowed: boolean): Promise<void> {
    if (ms <= 0) return;
    if (!allowed || ms > SHORT_WAIT_MS) {
      const text = ms > 90_000 ? `${Math.ceil(ms / 60_000)} minutes` : `${Math.ceil(ms / 1000)} seconds`;
      throw new ProcoreError('busy', `Procore's request limit is used up. Try again in about ${text}`, true);
    }
    await this.sleep(ms);
  }
}

/** How long Procore wants us to wait before the next request, in milliseconds. 0 when it doesn't say. */
function waitAfter(response: Response): number {
  const { headers, status } = response;
  if (status === 503) return (Number(headers.get('Retry-After')) || 1) * 1000;
  if (status !== 429 && headers.get('X-Rate-Limit-Remaining') !== '0') return 0;
  const reset = Number(headers.get('X-Rate-Limit-Reset') ?? Number.NaN);
  // Compare with Procore's own clock. Without headers, assume the 10-second limit.
  const now = Date.parse(headers.get('Date') ?? '') || Date.now();
  const wait = Number.isFinite(reset) ? Math.max(0, reset * 1000 - now) : 10_000;
  return wait + Math.random() * 1000;
}

/** Turn an HTTP error into a short message. After a 5xx or a timeout, a create may still have been saved. */
async function refusal(response: Response, method: 'GET' | 'POST'): Promise<ProcoreError> {
  const { status } = response;
  let detail = '';
  try {
    const body = await limitedJson(response);
    const text = body.message ?? body.error ?? body.errors ?? body.reason;
    detail = (typeof text === 'string' ? text : JSON.stringify(text ?? '')).replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').slice(0, 200);
  } catch {
    // No readable detail; the status is enough.
  }
  if (status === 401) {
    return new ProcoreError('signed_out', "Procore no longer accepts this sign-in. Open this server's /login page, sign in again, then retry", true);
  }
  if (status === 403) {
    return /not connected/i.test(detail)
      ? new ProcoreError('not_installed', 'The app behind this server is not installed in the Procore company. A company admin has to install it', true)
      : new ProcoreError('no_permission', 'Your Procore permissions do not allow this', true);
  }
  if (status === 404) return new ProcoreError('not_found', 'Procore has no such record, or you have no access to it', true);
  if (status === 400 || status === 409 || status === 422) {
    return new ProcoreError('refused', `Procore refused the request${detail ? `: ${detail}` : ''}`, true);
  }
  return new ProcoreError('procore_error', `Procore answered with HTTP ${status}`, method === 'GET');
}

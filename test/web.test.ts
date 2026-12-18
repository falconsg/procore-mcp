/** Signing in and approving, as a browser would do it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DemoEnvironment, demoEnvironment } from '../demo/environment';
import { CLINIC, demoDay, PEOPLE } from '../demo/fake-procore';
import type { Env } from '../src/env';
import { noteFrom, rfiFrom } from '../src/proposals/draft';
import { webHandler } from '../src/web/router';

const ORIGIN = 'https://procore.example.com';
let demo: DemoEnvironment;
const background = { waitUntil: vi.fn() };

beforeEach(async () => {
  demo = await demoEnvironment();
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => demo.procore.fetch(input, init));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A browser with a cookie jar. */
class Browser {
  private readonly cookies = new Map<string, string>();

  async request(path: string, init: RequestInit = {}, env: Env = demo.env): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    const response = await webHandler.fetch(new Request(ORIGIN + path, { ...init, headers }), env as never, background);
    for (const cookie of response.headers.getSetCookie()) {
      expect(cookie).toMatch(/^__Host-.+; Path=\/; .*Secure; HttpOnly; SameSite=Lax$/);
      const [name, value] = cookie.split(';')[0].split(/=(.*)/s);
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    return response;
  }

  async signIn(who: keyof typeof PEOPLE = 'morgan', env?: Env): Promise<Response> {
    const start = await this.request('/login', {}, env);
    const procore = new URL(start.headers.get('Location')!);
    expect(procore.origin + procore.pathname).toBe('https://login-sandbox.procore.com/oauth/authorize');
    expect(procore.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/login/callback`);
    return this.request(`/login/callback?code=${who}&state=${procore.searchParams.get('state')}`, {}, env);
  }

  async page(): Promise<string> {
    return (await this.request('/approvals')).text();
  }

  async post(path: string, fields: Record<string, string>, origin = ORIGIN): Promise<Response> {
    const csrf = /name="csrf" value="([^"]+)"/.exec(await this.page())?.[1] ?? '';
    const body = new URLSearchParams({ csrf, ...fields }).toString();
    return this.request(path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(body.length) },
      body,
    });
  }
}

const propose = async (question = 'May we feed level 2 from LP-1?') =>
  (
    await demo.services.proposals.propose(
      rfiFrom({ project_id: CLINIC, subject: 'Temporary power', question, rfi_manager_id: PEOPLE.morgan.id }),
      demo.jordan,
    )
  ).proposal.id;

describe('unfinished setup', () => {
  it.each<[Partial<Env>, string]>([
    [{ TOKEN_ENCRYPTION_KEY: undefined, PROCORE_CLIENT_ID: 'npx wrangler secret put PROCORE_CLIENT_ID' }, 'PROCORE_CLIENT_ID, TOKEN_ENCRYPTION_KEY'],
    [{ PROCORE_ENVIRONMENT: 'prod' }, 'PROCORE_ENVIRONMENT must be sandbox or production'],
    [{ PROCORE_COMPANY_ID: '' }, 'PROCORE_COMPANY_ID is not set'],
    [{ PROCORE_PROJECT_IDS: 'all' }, 'PROCORE_PROJECT_IDS must be project numbers'],
  ])('says what is missing, without showing values', async (change, text) => {
    for (const path of ['/login', '/authorize']) {
      const response = await new Browser().request(path, {}, { ...demo.env, ...change } as Env);
      expect(response.status).toBe(503);
      const html = await response.text();
      expect(html).toContain(text);
      expect(html).not.toContain('wrangler');
    }
  });
});

describe('signing in', () => {
  it('sends strangers to sign in', async () => {
    for (const path of ['/approvals', '/procore/forget']) {
      expect((await new Browser().request(path)).headers.get('Location')).toBe('/login');
    }
  });

  it('accepts an approver', async () => {
    const browser = new Browser();
    expect((await browser.signIn()).headers.get('Location')).toBe('/approvals');
    expect(await browser.page()).toContain('signed in as morgan@example.com');
  });

  it('refuses people who are on no list, or who cannot open the company', async () => {
    const refused = await new Browser().signIn('morgan', { ...demo.env, ALLOWED_EMAILS: '', APPROVER_EMAILS: '' });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('not on this server');
    const outsider = await new Browser().signIn('casey', { ...demo.env, APPROVER_EMAILS: 'casey@example.com' });
    expect(outsider.status).toBe(403);
    expect(await outsider.text()).toContain('cannot open Procore company');
  });

  it('refuses a callback this browser did not start', async () => {
    const start = await new Browser().request('/login');
    const state = new URL(start.headers.get('Location')!).searchParams.get('state');
    expect((await new Browser().request(`/login/callback?code=morgan&state=${state}`)).status).toBe(400);
  });

  it('locks people out as soon as they are removed, or the company changes', async () => {
    const browser = new Browser();
    await browser.signIn();
    for (const change of [{ APPROVER_EMAILS: '', ALLOWED_EMAILS: '' }, { PROCORE_COMPANY_ID: '77' }]) {
      expect((await browser.request('/approvals', {}, { ...demo.env, ...change })).headers.get('Location')).toBe('/login');
    }
  });

  it('ends the session on sign out', async () => {
    const browser = new Browser();
    await browser.signIn();
    await browser.post('/logout', {});
    expect((await browser.request('/approvals')).headers.get('Location')).toBe('/login');
  });

  it('says so when someone clicks after the session has ended', async () => {
    const id = await propose();
    const response = await new Browser().request('/approvals/decide', {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: new URLSearchParams({ id, decision: 'approve' }),
    });
    expect(response.status).toBe(403);
    const page = await response.text();
    expect(page).toContain('You were signed out');
    expect(page).toContain('href="/login"');
    expect(demo.procore.creates).toHaveLength(0);
  });

  it('removes a Procore sign-in on request', async () => {
    const browser = new Browser();
    await browser.signIn();
    expect(await (await browser.post('/procore/forget', {})).text()).toContain('was removed from this server');
    expect(await demo.vault.signIn(demo.morgan.key)).toBeNull();
    expect(demo.procore.revoked).toBe(1);
    expect((await browser.request('/approvals')).headers.get('Location')).toBe('/login');
  });
});

describe('people who may propose but not approve', () => {
  it('see only their own proposals, and cannot decide', async () => {
    const id = await propose();
    await demo.services.proposals.propose(noteFrom({ project_id: CLINIC, date: demoDay(0), comment: "Morgan's note", is_issue: false }), demo.morgan);
    const browser = new Browser();
    await browser.signIn('jordan');
    const html = await browser.page();
    expect(html).toContain('Temporary power');
    expect(html).toContain('Waiting for an approver');
    expect(html).not.toContain('s note');
    expect(html).not.toContain('/approvals/decide');
    expect((await browser.post('/approvals/decide', { id, decision: 'approve' })).status).toBe(403);
    expect((await browser.post('/approvals/resolve', { id, decision: 'found' })).status).toBe(403);
    expect(demo.procore.creates).toHaveLength(0);
  });
});

describe('deciding', () => {
  let browser: Browser;
  beforeEach(async () => {
    browser = new Browser();
    await browser.signIn();
  });

  it('approves and creates, with a link to the record', async () => {
    const id = await propose();
    const html = await (await browser.post('/approvals/decide', { id, decision: 'approve' })).text();
    expect(html).toContain('Saved as a draft RFI');
    expect(html).toContain(`href="https://sandbox.procore.com/${CLINIC}/project/rfi/show/9500"`);
    expect(demo.procore.creates).toMatchObject([{ by: 'morgan@example.com' }]);
  });

  it('keeps creating when the person closes the page', async () => {
    background.waitUntil.mockClear();
    await browser.post('/approvals/decide', { id: await propose(), decision: 'approve' });
    expect(background.waitUntil).toHaveBeenCalledWith(expect.any(Promise));
  });

  it('counts only the warnings that were on the page', async () => {
    const id = await propose();
    demo.procore.data.rfis.push({ ...demo.procore.data.rfis[0], id: 9300, subject: 'Temporary power' });
    const decide = (seen: string) => browser.post('/approvals/decide', { id, decision: 'approve', seen });
    const html = await (await decide('')).text();
    expect(html).toContain('This may already be in Procore');
    expect(html).toContain('name="seen" value="9300"');
    await decide('');
    expect(demo.procore.creates).toHaveLength(0);
    await decide('9300');
    expect(demo.procore.creates).toHaveLength(1);
  });

  it('shows every waiting proposal, however many there are', async () => {
    for (let i = 0; i < 60; i++) await propose(`Question ${i}?`);
    expect((await browser.page()).match(/<section class="card"/g)).toHaveLength(60);
  });

  it('rejects without creating', async () => {
    const id = await propose();
    expect((await browser.post('/approvals/decide', { id, decision: 'reject' })).headers.get('Location')).toBe('/approvals?m=rejected');
    expect(demo.procore.creates).toHaveLength(0);
  });

  it('ignores forms from other sites, without the token, or by GET', async () => {
    const id = await propose();
    const decision = { id, decision: 'approve' };
    expect((await browser.post('/approvals/decide', decision, 'https://evil.example')).status).toBe(403);
    expect((await browser.post('/approvals/decide', { ...decision, csrf: 'wrong' })).status).toBe(403);
    await browser.request(`/approvals/decide?id=${id}&decision=approve`);
    expect(demo.procore.creates).toHaveLength(0);
  });

  it('shows text from Claude and from Procore as text', async () => {
    demo.procore.data.projects[0].name = '<script>alert(1)</script>';
    await propose('Is 3 < 4 "really" true?');
    const html = await browser.page();
    expect(html).not.toContain('<script');
    expect(html).toContain('&#60;script&#62;');
    expect(html).toContain('3 &#60; 4 &#34;really&#34;');
  });

  it('cannot be framed and runs no scripts', async () => {
    const { headers } = await browser.request('/approvals');
    expect(headers.get('Content-Security-Policy')).toMatch(/default-src 'none'.*frame-ancestors 'none'/);
    expect(headers.get('Cache-Control')).toBe('no-store');
  });

  it('asks a person to settle an unclear answer', async () => {
    const id = await propose();
    demo.procore.nextCreate = 'saved_but_no_answer';
    const html = await (await browser.post('/approvals/decide', { id, decision: 'approve' })).text();
    expect(html).toContain('This may or may not be in Procore');
    await browser.post('/approvals/resolve', { id, decision: 'found' });
    expect((await demo.services.proposals.list(null))[0].status).toBe('created');
  });

  it('asks to sign in again when the Procore sign-in has ended', async () => {
    const id = await propose();
    await demo.vault.forgetSignIn(demo.morgan.key);
    expect(await browser.page()).toContain('Your Procore sign-in has ended');
    const html = await (await browser.post('/approvals/decide', { id, decision: 'approve' })).text();
    expect(html).toContain('Nothing was created');
    expect(demo.procore.creates).toHaveLength(0);
  });
});

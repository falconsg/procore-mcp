import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type DemoEnvironment, demoEnvironment } from '../demo/environment';
import { CLINIC, FakeProcore } from '../demo/fake-procore';
import { seal, unseal } from '../src/crypto';
import type { Fetcher } from '../src/http';
import { AccessRefused, finishSignIn, forgetSignIn, getAccessToken } from '../src/procore/connection';

const LATER = 5_400_000; // Procore's access tokens last 90 minutes

let demo: DemoEnvironment;
beforeEach(async () => {
  vi.useRealTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  demo = await demoEnvironment();
});
const token = (fetcher: Fetcher = demo.procore.fetch) => getAccessToken(demo.env, demo.vault, demo.jordan.key, fetcher);
const later = () => vi.useFakeTimers({ now: Date.now() + LATER, toFake: ['Date'] });

describe('signing in with Procore', () => {
  const signIn = (code: string, env = demo.env) =>
    finishSignIn(env, demo.vault, { code, redirectUri: 'https://x.example/callback' }, demo.procore.fetch);

  it('refuses people who are not on a list, and ends their sign-in', async () => {
    await expect(signIn('jordan', { ...demo.env, ALLOWED_EMAILS: '', APPROVER_EMAILS: '' })).rejects.toThrow(AccessRefused);
    expect(demo.procore.revoked).toBe(1);
  });

  it('refuses people who cannot open the company, even when they are on the list', async () => {
    await expect(signIn('casey', { ...demo.env, ALLOWED_EMAILS: 'casey@example.com' })).rejects.toThrow(/cannot open Procore company 4021/);
    expect(await demo.vault.signIn('sandbox-4021-503')).toBeNull();
  });

  it('stores tokens encrypted, tied to one person', async () => {
    const data = (await demo.vault.signIn(demo.jordan.key))!;
    expect(data).toMatch(/^v1\./);
    expect(data).not.toContain('demo-');
    await demo.vault.saveSignIn(demo.morgan.key, data, Date.now());
    await expect(getAccessToken(demo.env, demo.vault, demo.morgan.key, demo.procore.fetch)).rejects.toThrow();
  });

  it('opens a sealed value only for the purpose it was made for', async () => {
    const sealed = await seal({ a: 1 }, demo.env.TOKEN_ENCRYPTION_KEY, 'one');
    expect(await unseal(sealed, demo.env.TOKEN_ENCRYPTION_KEY, 'one')).toEqual({ a: 1 });
    await expect(unseal(sealed, demo.env.TOKEN_ENCRYPTION_KEY, 'two')).rejects.toThrow();
  });
});

describe('keeping the sign-in fresh', () => {
  it('reuses a valid token and refreshes an old one', async () => {
    expect(await token()).toBe('demo-access-1');
    later();
    expect(await token()).toBe('demo-access-3');
    expect(await token()).toBe('demo-access-3');
    expect(demo.procore.tokenRequests).toBe(3);
  });

  it('refreshes once when many requests arrive together', async () => {
    later();
    expect(new Set(await Promise.all(Array.from({ length: 8 }, () => token())))).toEqual(new Set(['demo-access-3']));
    expect(demo.procore.tokenRequests).toBe(3);
  });

  it('asks the person to sign in again after a failed refresh, instead of retrying', async () => {
    later();
    const broken = vi.fn<Fetcher>(async () => Response.json({ error: 'invalid_grant' }, { status: 401 }));
    await expect(token(broken)).rejects.toThrow(/sign in again/);
    await expect(token(broken)).rejects.toThrow(/sign in again/);
    expect(broken).toHaveBeenCalledTimes(1);
  });

  it('keeps the sign-in when Procore only says "too many requests"', async () => {
    later();
    await expect(token(async () => FakeProcore.tooMany(5))).rejects.toThrow(/too many requests/);
    expect(await token()).toBe('demo-access-3');
  });

  it('does not refresh again when another request just did', async () => {
    later();
    const stale = await demo.vault.signIn(demo.jordan.key);
    await token();
    const requests = demo.procore.tokenRequests;
    const vault = { ...demo.vault, signIn: async () => stale, beginRefresh: demo.vault.beginRefresh, finishRefresh: demo.vault.finishRefresh };
    expect(await getAccessToken(demo.env, vault as typeof demo.vault, demo.jordan.key, demo.procore.fetch)).toBe('demo-access-3');
    expect(demo.procore.tokenRequests).toBe(requests);
  });

  it('a new sign-in wins over a refresh that is still running', async () => {
    later();
    const fresh = await seal({ accessToken: 'new', refreshToken: 'r', accessExpiresAt: Date.now() + LATER, redirectUri: 'x' }, demo.env.TOKEN_ENCRYPTION_KEY, `procore-tokens:${demo.jordan.key}`);
    await token(async (input, init) => {
      await demo.vault.saveSignIn(demo.jordan.key, fresh, Date.now());
      return demo.procore.fetch(input, init);
    });
    expect(await token()).toBe('new');
  });

  it('forgets the tokens even if Procore cannot be reached', async () => {
    const offline = async () => {
      throw new Error('offline');
    };
    expect(await forgetSignIn(demo.env, demo.vault, demo.jordan.key, offline)).toBe(false);
    expect(await demo.vault.signIn(demo.jordan.key)).toBeNull();
    expect(await demo.vault.signIn(demo.morgan.key)).not.toBeNull();
  });
});

describe('rate limits and errors', () => {
  const rfis = () => demo.services.procoreFor(demo.jordan).rfis(CLINIC, { status: 'open', overdue: false, page: 1, limit: 25 });
  const answers = (...responses: Response[]) => demo.procore.interruptions.push(...responses);

  it("sits out Procore's 10-second limit and carries on", async () => {
    answers(FakeProcore.tooMany(4));
    expect((await rfis()).total).toBe(2);
    expect(demo.waits[0]).toBeGreaterThan(3000);
    expect(demo.waits[0]).toBeLessThan(6000);
  });

  it('gives up after three tries', async () => {
    answers(...Array.from({ length: 5 }, () => FakeProcore.tooMany(4)));
    await expect(rfis()).rejects.toThrow(/request limit is used up/);
    expect(demo.procore.interruptions).toHaveLength(2);
  });

  it('does not wait for the hourly limit, and stops asking until it is over', async () => {
    answers(FakeProcore.tooMany(1800));
    await expect(rfis()).rejects.toThrow(/about 3[01] minutes/);
    const before = demo.procore.reads.length;
    await expect(rfis()).rejects.toThrow(/request limit/);
    expect(demo.procore.reads.length).toBe(before);
    expect(demo.waits).toEqual([]);
    // Procore counts per person, so a colleague can carry on.
    const { total } = await demo.services.procoreFor(demo.morgan).rfis(CLINIC, { status: 'open', overdue: false, page: 1, limit: 25 });
    expect(total).toBe(3);
  });

  it('waits as long as Procore asks when it is overloaded', async () => {
    answers(new Response('busy', { status: 503, headers: { 'Retry-After': '2' } }));
    expect((await rfis()).total).toBe(2);
    expect(demo.waits).toEqual([2000]);
  });

  it.each([
    [403, 'App is not connected to this company', /not installed in the Procore company/],
    [403, 'You do not have access', /permissions do not allow/],
    [404, 'Not found', /no such record/],
    [401, 'expired', /sign in again/],
    [500, 'oops', /HTTP 500/],
  ])('explains HTTP %i "%s"', async (status, message, expected) => {
    answers(Response.json({ code: status, message }, { status }));
    await expect(rfis()).rejects.toThrow(expected);
  });
});

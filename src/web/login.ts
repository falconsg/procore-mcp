/** Procore sign-in for the approvals page. Also renews the sign-in Claude uses. */
import { randomToken, sha256 } from '../crypto';
import type { Env, Person } from '../env';
import type { Fetcher } from '../http';
import { AccessRefused, finishSignIn } from '../procore/connection';
import { signInUrl } from '../procore/oauth';
import { rateLimiterFor } from '../rate-limit';
import type { Vault } from '../vault/store';
import { clearCookie, openFlow, redirect, setCookie, startFlow } from './cookies';
import { messagePage } from './html';

export const SESSION_COOKIE = '__Host-session';
const SESSION_SECONDS = 8 * 3600;
const again = { href: '/login', label: 'Sign in again' };

/** Start a browser session. Only the hash of the session id is stored. */
export async function createSession(vault: Vault, person: Person, now = Date.now()): Promise<string> {
  const id = randomToken();
  await vault.createSession(await sha256(id), person.key, person.email, randomToken(), now + SESSION_SECONDS * 1000, now);
  return setCookie(SESSION_COOKIE, id, SESSION_SECONDS);
}

export async function handleLogin(request: Request, env: Env, vault: Vault, fetcher: Fetcher): Promise<Response> {
  const url = new URL(request.url);
  const redirectUri = `${url.origin}/login/callback`;

  if (url.pathname === '/login') {
    const visitor = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    if (!(await rateLimiterFor(env.RATE_LIMITER)(`login:${visitor}`))) {
      return messagePage('Please wait', 'Too many sign-in attempts. Try again in a minute.', 429);
    }
    const flow = await startFlow(env, 'login');
    return redirect(signInUrl(env, redirectUri, flow.state), [flow.cookie]);
  }

  const code = url.searchParams.get('code');
  if (!(await openFlow(request, env, 'login')) || !code) {
    return messagePage('Sign-in did not finish', 'It was cancelled or took too long.', 400, again);
  }
  try {
    const person = await finishSignIn(env, vault, { code, redirectUri }, fetcher);
    await vault.addAudit(Date.now(), person.email, 'signed in', null);
    return redirect('/approvals', [await createSession(vault, person), clearCookie()]);
  } catch (error) {
    if (error instanceof AccessRefused) return messagePage('Access not allowed', error.message, 403, again);
    throw error;
  }
}

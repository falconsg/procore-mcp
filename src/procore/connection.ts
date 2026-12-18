/**
 * Each person's own Procore sign-in.
 *
 * Tokens are sealed (AES-256-GCM) before they reach storage. Procore's refresh
 * tokens work once, so two refreshes at the same time could lose the sign-in.
 * A lease in the Durable Object lets one request refresh while the others wait.
 */
import { randomToken, seal, unseal } from '../crypto';
import type { Person } from '../env';
import { type AccessLists, mayApprove, mayUseClaude } from '../auth/allowlist';
import { defaultFetcher, type Fetcher, limitedJson } from '../http';
import type { Vault } from '../vault/store';
import { companyId, companyKey, hosts, type ProcoreConfig } from './environment';
import { ProcoreError } from './errors';
import { requestTokens, revokeTokens, type Tokens } from './oauth';

interface SavedSignIn extends Tokens {
  /** Procore wants the original redirect address again on every refresh. */
  redirectUri: string;
}

/** The sign-in worked, but this person may not use the server. */
export class AccessRefused extends Error {}

const purpose = (personKey: string) => `procore-tokens:${personKey}`;
const signInAgain = () =>
  new ProcoreError('signed_out', "Your Procore sign-in has ended. Open this server's /login page, sign in again, then retry", true);

/** Finish "Sign in with Procore": check who it is, then keep their tokens. */
export async function finishSignIn(
  env: ProcoreConfig & AccessLists,
  vault: Vault,
  callback: { code: string; redirectUri: string },
  fetcher: Fetcher = defaultFetcher,
): Promise<Person> {
  const { code, redirectUri } = callback;
  const tokens = await requestTokens(env, { grant_type: 'authorization_code', code, redirect_uri: redirectUri }, fetcher);
  try {
    const me = await read(env, '/rest/v1.0/me', tokens, fetcher);
    if (!Number.isSafeInteger(me?.id) || typeof me?.login !== 'string') throw new Error('Procore did not say who signed in');
    const person: Person = { key: `${companyKey(env)}-${me.id}`, email: me.login.toLowerCase() };

    if (!mayUseClaude(person.email, env) && !mayApprove(person.email, env)) {
      throw new AccessRefused(`${person.email} is not on this server's list of people.`);
    }
    if (!(await seesCompany(env, tokens, fetcher))) {
      throw new AccessRefused(
        `${person.email} cannot open Procore company ${companyId(env)} through this app. Either this is the wrong Procore account, or the app is not installed in that company yet.`,
      );
    }
    const saved: SavedSignIn = { ...tokens, redirectUri };
    await vault.saveSignIn(person.key, await seal(saved, env.TOKEN_ENCRYPTION_KEY, purpose(person.key)), Date.now());
    return person;
  } catch (error) {
    await revokeTokens(env, tokens.accessToken, fetcher); // don't leave a sign-in open that nobody will use
    throw error;
  }
}

async function read(config: ProcoreConfig, path: string, tokens: Tokens, fetcher: Fetcher): Promise<any> {
  const response = await fetcher(hosts(config).api + path, {
    headers: { Authorization: `Bearer ${tokens.accessToken}`, Accept: 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new ProcoreError('sign_in_failed', `Procore answered with HTTP ${response.status}`, true);
  return limitedJson(response, 2_000_000);
}

async function seesCompany(config: ProcoreConfig, tokens: Tokens, fetcher: Fetcher): Promise<boolean> {
  const perPage = 100;
  for (let page = 1; page <= 20; page++) {
    const companies: unknown = await read(config, `/rest/v1.0/companies?page=${page}&per_page=${perPage}`, tokens, fetcher);
    if (!Array.isArray(companies)) return false;
    if (companies.some((company) => String(company?.id) === companyId(config))) return true;
    if (companies.length < perPage) return false;
  }
  return false;
}

/** Refresh this long before the access token ends, so it cannot end halfway through a request. */
const SPARE_MS = 60_000;
const REFRESH_WAITS_MS = [250, 500, 1000, 2000];

/** A valid access token for this person, refreshed when it has under a minute left. */
export async function getAccessToken(
  config: ProcoreConfig,
  vault: Vault,
  personKey: string,
  fetcher: Fetcher = defaultFetcher,
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const now = Date.now();
    const data = await vault.signIn(personKey);
    if (!data) throw signInAgain();
    const saved = await unseal<SavedSignIn>(data, config.TOKEN_ENCRYPTION_KEY, purpose(personKey));
    if (saved.accessExpiresAt > now + SPARE_MS) return saved.accessToken;

    const lease = randomToken();
    const locked = await vault.beginRefresh(personKey, lease, now);
    if (locked) return refresh(config, vault, personKey, lease, locked, fetcher);
    if (attempt >= REFRESH_WAITS_MS.length) {
      throw new ProcoreError('busy', 'The Procore sign-in is being refreshed. Try again in a moment', true);
    }
    await new Promise((resolve) => setTimeout(resolve, REFRESH_WAITS_MS[attempt]));
  }
}

async function refresh(
  config: ProcoreConfig,
  vault: Vault,
  personKey: string,
  lease: string,
  locked: string,
  fetcher: Fetcher,
): Promise<string> {
  let keep: string | null = null;
  try {
    // Use the tokens that came with the lease, not the copy read before it.
    const latest = await unseal<SavedSignIn>(locked, config.TOKEN_ENCRYPTION_KEY, purpose(personKey));
    if (latest.accessExpiresAt > Date.now() + SPARE_MS) {
      keep = locked; // another request refreshed it just before we got the lease
      return latest.accessToken;
    }
    const tokens = await requestTokens(
      config,
      { grant_type: 'refresh_token', refresh_token: latest.refreshToken, redirect_uri: latest.redirectUri },
      fetcher,
    );
    keep = await seal({ ...latest, ...tokens } satisfies SavedSignIn, config.TOKEN_ENCRYPTION_KEY, purpose(personKey));
    return tokens.accessToken;
  } catch (error) {
    // "Too many requests" leaves the refresh token unused. After anything else it
    // may be used up, so the person signs in again rather than us guessing.
    if (error instanceof ProcoreError && error.code === 'sign_in_busy') {
      keep = locked;
      throw error;
    }
    console.error(JSON.stringify({ event: 'refresh_failed', reason: error instanceof ProcoreError ? error.message : 'unknown' }));
    throw signInAgain();
  } finally {
    await vault.finishRefresh(personKey, lease, keep, Date.now());
  }
}

/** Forget this person's tokens first, then ask Procore to end the sign-in. Returns whether Procore confirmed. */
export async function forgetSignIn(config: ProcoreConfig, vault: Vault, personKey: string, fetcher: Fetcher = defaultFetcher): Promise<boolean> {
  const data = await vault.forgetSignIn(personKey);
  if (!data) return true;
  const saved = await unseal<SavedSignIn>(data, config.TOKEN_ENCRYPTION_KEY, purpose(personKey));
  return revokeTokens(config, saved.accessToken, fetcher);
}

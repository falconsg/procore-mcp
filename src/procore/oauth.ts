/**
 * Procore OAuth 2.0: sign-in address, code exchange, refresh and revoke.
 * https://developers.procore.com/documentation/oauth-endpoints
 */
import { defaultFetcher, type Fetcher, limitedJson } from '../http';
import { hosts, type ProcoreConfig } from './environment';
import { ProcoreError } from './errors';

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
}

const failure = (reason: string, code = 'sign_in_failed') => new ProcoreError(code, `Procore sign-in failed: ${reason}`, true);

export function signInUrl(config: ProcoreConfig, redirectUri: string, state: string): string {
  const url = new URL('/oauth/authorize', hosts(config).login);
  url.search = new URLSearchParams({
    client_id: config.PROCORE_CLIENT_ID,
    response_type: 'code',
    redirect_uri: redirectUri,
    state,
  }).toString();
  return url.href;
}

export type Grant =
  | { grant_type: 'authorization_code'; code: string; redirect_uri: string }
  | { grant_type: 'refresh_token'; refresh_token: string; redirect_uri: string };

const post = (config: ProcoreConfig, path: string, fields: Record<string, string>, fetcher: Fetcher) =>
  fetcher(hosts(config).login + path, {
    method: 'POST',
    redirect: 'manual',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.PROCORE_CLIENT_ID, client_secret: config.PROCORE_CLIENT_SECRET, ...fields }).toString(),
    signal: AbortSignal.timeout(10_000),
  });

/**
 * Never retry this blindly. A code and a refresh token each work once, and a
 * timeout can happen after Procore used them up.
 */
export async function requestTokens(
  config: ProcoreConfig,
  grant: Grant,
  fetcher: Fetcher = defaultFetcher,
  now = Date.now(),
): Promise<Tokens> {
  let response: Response;
  try {
    response = await post(config, '/oauth/token', { ...grant }, fetcher);
  } catch {
    throw failure('no answer from Procore');
  }
  if (response.status === 429) throw failure('too many requests, try again in a minute', 'sign_in_busy');
  let data: Record<string, unknown>;
  try {
    data = await limitedJson(response);
  } catch {
    throw failure('unreadable answer from Procore');
  }
  if (!response.ok) {
    const known = ['invalid_grant', 'invalid_client', 'invalid_request', 'unauthorized_client'].includes(String(data.error));
    throw failure(known ? String(data.error) : `HTTP ${response.status}`);
  }
  const seconds = Number(data.expires_in);
  if (typeof data.access_token !== 'string' || typeof data.refresh_token !== 'string' || !(seconds > 0)) {
    throw failure('unexpected answer from Procore');
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token, accessExpiresAt: now + seconds * 1000 };
}

/** End a sign-in at Procore. Revoking the access token also ends its refresh token. Returns whether Procore confirmed. */
export async function revokeTokens(config: ProcoreConfig, accessToken: string, fetcher: Fetcher = defaultFetcher): Promise<boolean> {
  try {
    return (await post(config, '/oauth/revoke', { token: accessToken }, fetcher)).ok;
  } catch {
    return false;
  }
}

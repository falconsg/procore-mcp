/**
 * The interactive half of connecting Claude: /authorize and /callback.
 *
 * Claude (the MCP client) is sent to /authorize. We show a consent page, then hand
 * the browser to Procore's own sign-in. Procore sends it back to /callback, where we
 * check who it is and finish. Token, registration and metadata endpoints are served
 * by workers-oauth-provider.
 */
import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  type OAuthHelpers,
} from '@cloudflare/workers-oauth-provider';
import type { Env, Person } from '../env';
import { AccessRefused, finishSignIn } from '../procore/connection';
import { signInUrl } from '../procore/oauth';
import { vaultFor } from '../vault/durable-object';
import { consentPage, messagePage } from '../web/html';
import { mayUseClaude } from './allowlist';

type HandlerEnv = Env & { OAUTH_PROVIDER: OAuthHelpers };

function redirect(location: string, headers: Headers = new Headers()): Response {
  headers.set('Location', location);
  return new Response(null, { status: 302, headers });
}

const callbackUrl = (request: Request) => `${new URL(request.url).origin}/callback`;

export async function handleClaudeSignIn(request: Request, env: HandlerEnv): Promise<Response> {
  const { pathname } = new URL(request.url);
  try {
    if (pathname === '/authorize' && request.method === 'GET') return await showConsent(request, env);
    if (pathname === '/authorize' && request.method === 'POST') return await handleConsent(request, env);
    if (pathname === '/callback' && request.method === 'GET') return await handleCallback(request, env);
    return new Response('Not found', { status: 404 });
  } catch (error) {
    return renderAuthError(error);
  }
}

/** GET /authorize: validate the client's request, then ask for consent. */
async function showConsent(request: Request, env: HandlerEnv): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const authRequest = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  consent.headers.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(
    consentPage({
      clientName: details.clientName,
      clientDomain: details.clientDomain,
      redirectHost: details.redirectHost,
      redirectIsLoopback: details.redirectIsLoopback,
      handle: consent.handle,
    }),
    { headers: consent.headers },
  );
}

/** POST /authorize: on approval, go to Procore's sign-in. */
async function handleConsent(request: Request, env: HandlerEnv): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const form = await request.formData();
  const handle = String(form.get('handle') ?? '');
  if (form.get('decision') !== 'approve') {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const approved = await oauth.approveConsent(request, handle);
  const { state, headers } = await oauth.beginUpstream(approved.request, { data: {}, headers: approved.headers });
  return redirect(signInUrl(env, callbackUrl(request), state), headers);
}

/** GET /callback: swap Procore's code for tokens, check the person, finish the grant. */
async function handleCallback(request: Request, env: HandlerEnv): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const params = new URL(request.url).searchParams;
  const { request: original, headers } = await oauth.finishUpstream(request);
  const code = params.get('code');
  if (params.get('error') || !code) return redirect(authorizationErrorRedirect(original, 'access_denied'), headers);

  const person: Person = await finishSignIn(env, vaultFor(env), { code, redirectUri: callbackUrl(request) });
  if (!mayUseClaude(person.email, env)) {
    return refused(`${person.email} can approve here, but is not on the list of people who may connect Claude.`);
  }
  const { redirectTo } = await oauth.completeAuthorization({
    request: original,
    userId: person.key,
    metadata: { email: person.email },
    scope: original.scope,
    props: person,
  });
  console.log(JSON.stringify({ event: 'claude_connected', user: person.email }));
  return redirect(redirectTo, headers);
}

const refused = (reason: string) =>
  messagePage('Access not allowed', `${reason} Ask the owner of this server for help, then connect again.`, 403);

/** Map errors to a redirect (when safe) or a page that says what to do. */
function renderAuthError(error: unknown): Response {
  if (error instanceof AccessRefused) return refused(error.message);
  if (error instanceof AuthorizationError) {
    if (error.redirectTo) return Response.redirect(error.redirectTo, 302); // client and redirect URI were validated
    return messagePage('Sign-in could not continue', `${error.description} Please start connecting again from Claude.`, 400);
  }
  if (error instanceof CimdFetchError) {
    return messagePage('Sign-in could not continue', 'The app asking for access could not be verified.', 400);
  }
  console.error(JSON.stringify({ event: 'auth_error', message: error instanceof Error ? error.message : 'unknown' }));
  return messagePage('Sign-in failed', 'Something went wrong while signing in. Please start connecting again from Claude.', 500);
}

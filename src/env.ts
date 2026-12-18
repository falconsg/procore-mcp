/**
 * Bindings, settings and secrets available to the Worker.
 * Values come from wrangler.jsonc (bindings, vars) and `wrangler secret put` (secrets).
 */
import type { ProcoreVault } from './vault/durable-object';

export interface Env {
  /** KV namespace used by @cloudflare/workers-oauth-provider for Claude's own sign-in. */
  OAUTH_KV: KVNamespace;
  /** Durable Object holding the encrypted Procore tokens, proposals, sessions and activity log. */
  VAULT: DurableObjectNamespace<ProcoreVault>;
  /** Optional Cloudflare rate limiting binding (see wrangler.jsonc "ratelimits"). */
  RATE_LIMITER?: RateLimit;

  /** Comma-separated Procore login emails that may connect Claude (read and propose). */
  ALLOWED_EMAILS?: string;
  /** Comma-separated Procore login emails that may approve proposals. */
  APPROVER_EMAILS?: string;

  /** "sandbox" or "production". Anything else is refused. */
  PROCORE_ENVIRONMENT: string;
  /** The one Procore company this server may talk to. */
  PROCORE_COMPANY_ID: string;
  /** Optional comma-separated project ids. Empty means every project the person can see. */
  PROCORE_PROJECT_IDS?: string;
  /** Approved proposals are created in Procore only when this is "true". */
  CREATING_ENABLED?: string;

  /** Secrets. */
  PROCORE_CLIENT_ID: string;
  PROCORE_CLIENT_SECRET: string;
  /** 32 random bytes, base64url. Encrypts Procore tokens and sign-in cookies. */
  TOKEN_ENCRYPTION_KEY: string;
}

/** Someone who signed in with Procore. Also what the MCP handler gets as ctx.props. */
export type Person = {
  /** Environment, company and Procore user id, e.g. "sandbox-1234-567". Finds this person's tokens. */
  key: string;
  /** The email they sign in to Procore with, in lower case. */
  email: string;
};

/** Minimal shape of the Workers rate limiting binding. */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

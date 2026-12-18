/** Everything that is not /mcp or a token endpoint: connecting Claude, signing in, and approving. */
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { handleClaudeSignIn } from '../auth/claude';
import type { Env } from '../env';
import { allowedProjects, companyId, hosts } from '../procore/environment';
import { ProcoreError } from '../procore/errors';
import { buildServices } from '../services';
import { vaultFor } from '../vault/durable-object';
import { APPROVAL_PATHS, type Background, handleApprovals } from './approvals';
import { messagePage } from './html';
import { handleLogin } from './login';

const REQUIRED = ['PROCORE_CLIENT_ID', 'PROCORE_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY'] as const;

/** What is missing or clearly not a value, such as a pasted command. Names only, never values. */
export function setupProblem(env: Env): string | null {
  const missing = REQUIRED.filter((name) => !env[name]?.trim() || /\s/.test(env[name].trim()));
  if (missing.length) return `These settings are missing or not valid: ${missing.join(', ')}.`;
  try {
    hosts(env);
    companyId(env);
    allowedProjects(env);
    return null;
  } catch (error) {
    if (error instanceof ProcoreError) return `${error.message}.`;
    throw error;
  }
}

type HandlerEnv = Env & { OAUTH_PROVIDER: OAuthHelpers };

export const webHandler = {
  async fetch(request: Request, env: HandlerEnv, ctx: Background): Promise<Response> {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === '/' && request.method === 'GET') {
        return messagePage(
          'Procore for Claude',
          'Add the /mcp address of this server as a custom connector in Claude. Proposals are approved on the approvals page.',
          200,
          { href: '/approvals', label: 'Open approvals' },
        );
      }
      const problem = setupProblem(env);
      if (problem) return messagePage('Setup is not finished', problem, 503);
      if (pathname === '/authorize' || pathname === '/callback') return await handleClaudeSignIn(request, env);

      const services = buildServices(env, vaultFor(env));
      if ((pathname === '/login' || pathname === '/login/callback') && request.method === 'GET') {
        return await handleLogin(request, env, services.vault, services.fetcher);
      }
      if (APPROVAL_PATHS.includes(pathname)) return await handleApprovals(request, env, services, ctx);
      return new Response('Not found', { status: 404 });
    } catch (error) {
      console.error(JSON.stringify({ event: 'page_error', path: pathname, message: error instanceof Error ? error.message : 'unknown' }));
      return messagePage('Something went wrong', 'The page could not be loaded. The server log has details.', 500, {
        href: '/approvals',
        label: 'Back to approvals',
      });
    }
  },
};

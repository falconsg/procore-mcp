/**
 * Handles authenticated requests to /mcp (streamable HTTP).
 * workers-oauth-provider has already checked the access token and put the
 * signed-in person on ctx.props.
 */
import { createMcpHandler } from 'agents/mcp/server';
import { mayUseClaude } from '../auth/allowlist';
import type { Env, Person } from '../env';
import { consoleLogger } from '../log';
import { companyKey } from '../procore/environment';
import { rateLimiterFor } from '../rate-limit';
import { buildServices } from '../services';
import { vaultFor } from '../vault/durable-object';
import { buildMcpServer } from './server';

export const MCP_PATH = '/mcp';

export const mcpApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { key, email } = (ctx as ExecutionContext & { props?: Partial<Person> }).props ?? {};
    if (!key || !email) return new Response('Unauthorized', { status: 401 });

    // Checked on every call, so removing someone or changing the company takes effect at once.
    if (!mayUseClaude(email, env) || !key.startsWith(`${companyKey(env)}-`)) {
      console.log(JSON.stringify({ event: 'access_refused', user: email }));
      return new Response('Forbidden: this account may not use this server.', { status: 403 });
    }

    const person: Person = { key, email };
    const services = buildServices(env, vaultFor(env));
    const handler = createMcpHandler(
      () =>
        buildMcpServer({
          procore: services.procoreFor(person),
          proposals: services.proposals,
          approvalsUrl: `${new URL(request.url).origin}/approvals`,
          person,
          rateLimit: rateLimiterFor(env.RATE_LIMITER),
          log: consoleLogger,
        }),
      { route: MCP_PATH },
    );
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;

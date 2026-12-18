/**
 * `npm run demo:web`: the real approvals page and MCP endpoint on this computer,
 * with the made-up contractor. Procore's sign-in page is skipped here, in the demo only.
 */
import { createServer, type IncomingMessage } from 'node:http';
import { mcpApiHandler } from '../src/mcp/handler';
import { noteFrom, rfiFrom } from '../src/proposals/draft';
import { APPROVAL_PATHS, handleApprovals } from '../src/web/approvals';
import { redirect } from '../src/web/cookies';
import { createSession } from '../src/web/login';
import { type DemoEnvironment, demoEnvironment } from './environment';
import { CLINIC, demoDay, PEOPLE } from './fake-procore';

const PORT = Number(process.env.PORT ?? 8788);
const ORIGIN = `http://localhost:${PORT}`;

async function toRequest(message: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of message) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) if (value) headers.set(name, String(value));
  const hasBody = message.method !== 'GET' && message.method !== 'HEAD';
  return new Request(ORIGIN + message.url, { method: message.method, headers, ...(hasBody ? { body: Buffer.concat(chunks) } : {}) });
}

export async function run(): Promise<void> {
  const demo = await demoEnvironment();
  // The MCP handler builds its own services, so send its Procore calls to the made-up contractor.
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string, init?: RequestInit) =>
    String(input).includes('.procore.com') ? demo.procore.fetch(String(input), init) : realFetch(input, init)) as typeof fetch;
  await seed(demo);

  const server = createServer(async (message, reply) => {
    try {
      const request = await toRequest(message);
      const { pathname } = new URL(request.url);
      let response: Response;
      if (message.headers.host !== `localhost:${PORT}` && message.headers.host !== `127.0.0.1:${PORT}`) {
        response = new Response('This demo only answers on localhost', { status: 421 });
      } else if (pathname === '/mcp') {
        const ctx = { props: demo.jordan, waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
        response = await mcpApiHandler.fetch(request, demo.env, ctx);
      } else if (pathname === '/login') {
        response = redirect('/approvals', [await createSession(demo.vault, demo.morgan)]);
      } else if (APPROVAL_PATHS.includes(pathname)) {
        response = await handleApprovals(request, demo.env, demo.services);
      } else {
        response = pathname === '/' ? redirect('/approvals') : new Response('Not found', { status: 404 });
      }
      for (const [name, value] of response.headers) if (name !== 'set-cookie') reply.setHeader(name, value);
      reply.setHeader('set-cookie', response.headers.getSetCookie());
      reply.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error(error);
      reply.writeHead(500).end('Demo error');
    }
  });
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EADDRINUSE') throw error;
    console.error(`Another program is using port ${PORT}. Choose another one, for example: PORT=${PORT + 1} npm run demo:web`);
    process.exit(1);
  });
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Approvals page:   ${ORIGIN}/approvals (signed in as ${PEOPLE.morgan.name})`);
    console.log(`For Claude Code:  claude mcp add --transport http procore-demo ${ORIGIN}/mcp`);
    console.log('Everything is made up and forgotten when you stop it (Ctrl+C).');
  });
}

async function seed({ services, jordan, morgan }: DemoEnvironment): Promise<void> {
  const { proposals } = services;
  const earlier = await proposals.propose(
    noteFrom({ project_id: CLINIC, date: demoDay(-1), comment: 'Inspector asked for photos of the entry slab before backfill.', is_issue: false }),
    jordan,
  );
  await proposals.approve(earlier.proposal.id, morgan);
  await proposals.propose(
    rfiFrom({
      project_id: CLINIC,
      subject: 'Temporary power while panel LP-2 is on hold',
      question: 'RFI 12 puts the panel LP-2 rough-in on hold.\n\nMay we feed level 2 from LP-1 until the new location is confirmed?',
      rfi_manager_id: PEOPLE.morgan.id,
      drawing_number: 'E-201',
    }),
    jordan,
  );
  await proposals.propose(
    rfiFrom({
      project_id: CLINIC,
      subject: 'Door hardware for exam rooms',
      question: 'Which hardware set applies to exam rooms 4 to 9?',
      rfi_manager_id: PEOPLE.morgan.id,
    }),
    jordan,
  );
  await proposals.propose(
    noteFrom({ project_id: CLINIC, date: demoDay(0), comment: 'Level 2 rough-in stopped at grid B, waiting for RFI 12.', is_issue: true }),
    jordan,
  );
}

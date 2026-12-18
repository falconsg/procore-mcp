/**
 * The built Worker in Cloudflare's own runtime (workerd, through Miniflare), with
 * a real Durable Object and KV. Only Procore is replaced.
 *
 *   connect Claude over OAuth -> read -> propose -> approve in the browser -> read back
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

const ORIGIN = 'https://procore.example.com';
const COMPANY = 4021;
const PROJECT = { id: 70101, name: 'Riverside Clinic Addition', time_zone: 'US/Pacific', active: true };
const people = {
  jordan: { id: 501, login: 'jordan@example.com', name: 'Jordan Sample' },
  morgan: { id: 502, login: 'morgan@example.com', name: 'Morgan Example' },
};
const created = []; // { by, rfi }
let mf;

const list = (rows) => Response.json(rows, { headers: { Total: String(rows.length), 'Per-Page': '100', Link: '' } });

async function procore(request) {
  const url = new URL(request.url);
  if (url.href === 'https://login-sandbox.procore.com/oauth/token') {
    const code = new URLSearchParams(await request.text()).get('code');
    return Response.json({ access_token: code, refresh_token: `${code}-refresh`, expires_in: 5400, token_type: 'bearer' });
  }
  const who = people[request.headers.get('Authorization')?.replace('Bearer ', '')];
  if (url.origin !== 'https://sandbox.procore.com' || !who) return new Response('unexpected request in test', { status: 500 });
  const path = url.pathname.replace('/rest/', '');
  if (path === 'v1.0/me') return Response.json(who);
  if (path === 'v1.0/companies') return list([{ id: COMPANY, name: 'Example Builders' }]);
  if (request.headers.get('Procore-Company-Id') !== String(COMPANY)) return Response.json({ message: 'no company' }, { status: 400 });
  if (path === 'v1.1/projects') return list([PROJECT]);
  if (path.endsWith('/potential_rfi_managers')) return list([people.morgan]);
  const rfis = `v1.0/projects/${PROJECT.id}/rfis`;
  if (path === rfis && request.method === 'POST') {
    const { rfi } = await request.json();
    const saved = {
      id: 9500, status: rfi.draft ? 'draft' : 'open', subject: rfi.subject, reference: rfi.reference, rfi_manager: people.morgan,
      questions: [{ id: 1, plain_text_body: rfi.question.body, created_by: who.name, answers: [] }],
    };
    created.push({ by: who.login, saved });
    return Response.json(saved, { status: 201 });
  }
  if (path === rfis) return list(created.map((c) => c.saved));
  if (path === `${rfis}/9500` && created[0]) return Response.json(created[0].saved);
  return new Response('unexpected request in test', { status: 500 });
}

before(() => {
  assert.ok(readdirSync('dist').includes('index.js'), 'run npm run build:check first');
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: 'dist/index.js',
      compatibilityDate: '2026-12-01',
      compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
      durableObjects: { VAULT: { className: 'ProcoreVault', useSQLite: true } },
      kvNamespaces: ['OAUTH_KV'],
      bindings: {
        ALLOWED_EMAILS: people.jordan.login,
        APPROVER_EMAILS: people.morgan.login,
        PROCORE_ENVIRONMENT: 'sandbox',
        PROCORE_COMPANY_ID: String(COMPANY),
        CREATING_ENABLED: 'true',
        PROCORE_CLIENT_ID: 'id',
        PROCORE_CLIENT_SECRET: 'secret',
        TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64url'),
      },
      outboundService: procore,
    }),
  );
});
after(() => mf.dispose());

/** A browser with its own cookies. */
function browser() {
  const jar = new Map();
  return async (path, { form, ...init } = {}) => {
    const body = form && new URLSearchParams(form).toString();
    const response = await mf.dispatchFetch(ORIGIN + path, {
      redirect: 'manual',
      ...init,
      ...(form ? { method: 'POST', body } : {}),
      headers: {
        Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...init.headers,
        ...(form ? { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0].split(/=(.*)/s);
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    return response;
  };
}
const stateOf = (response) => encodeURIComponent(new URL(response.headers.get('Location')).searchParams.get('state'));

/** Connect Claude through OAuth 2.1 with PKCE, signing in to Procore as `who`. */
async function connectClaude(who) {
  const browse = browser();
  const redirect = 'https://claude.ai/api/mcp/auth_callback';
  const registered = await browse('/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: 'none' }),
  });
  assert.equal(registered.status, 201);
  const { client_id } = await registered.json();
  const verifier = 'v'.repeat(64);
  const authorize = new URLSearchParams({
    response_type: 'code', client_id, redirect_uri: redirect, state: 's', scope: 'offline_access', resource: `${ORIGIN}/mcp`,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  const consent = await (await browse(`/authorize?${authorize}`)).text();
  assert.match(consent, /cannot create, change or delete/);
  const approved = await browse('/authorize', { form: { handle: /name="handle" value="([^"]+)"/.exec(consent)[1], decision: 'approve' } });
  assert.match(approved.headers.get('Location'), /^https:\/\/login-sandbox\.procore\.com\/oauth\/authorize\?/);
  const finished = await browse(`/callback?code=${who}&state=${stateOf(approved)}`);
  if (finished.status !== 302) return { refused: finished.status };
  const code = new URL(finished.headers.get('Location')).searchParams.get('code');
  const token = await browse('/token', {
    form: { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id, code_verifier: verifier, resource: `${ORIGIN}/mcp` },
  });
  return token.json();
}

async function callTool(token, name, args) {
  const response = await mf.dispatchFetch(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  if (response.status !== 200) return { status: response.status };
  const text = await response.text();
  const message = JSON.parse(text.startsWith('{') ? text : /^data: (.+)$/m.exec(text)[1]);
  return JSON.parse(message.result.content[0].text);
}

test('read and propose through Claude, approve in the browser, create once', async () => {
  assert.equal((await connectClaude('morgan')).refused, 403); // may approve, but may not connect Claude
  const { access_token: claude } = await connectClaude('jordan');
  assert.ok(claude);
  assert.equal((await callTool('wrong', 'get_proposals', {})).status, 401);

  const { projects } = await callTool(claude, 'list_projects', {});
  assert.equal(projects[0].name, PROJECT.name);
  const { proposal } = await callTool(claude, 'propose_rfi', {
    project_id: PROJECT.id, subject: 'Temporary power', question: 'May we feed level 2 from LP-1?', rfi_manager_id: people.morgan.id,
  });
  assert.equal(proposal.status, 'pending');
  assert.equal(created.length, 0);

  // Morgan signs in on the approvals page, approves, and double-clicks.
  const browse = browser();
  const login = await browse('/login');
  assert.equal((await browse(`/login/callback?code=morgan&state=${stateOf(login)}`)).headers.get('Location'), '/approvals');
  const csrf = /name="csrf" value="([^"]+)"/.exec(await (await browse('/approvals')).text())[1];
  const form = { csrf, id: proposal.id, decision: 'approve' };
  const pages = await Promise.all([browse('/approvals/decide', { form }), browse('/approvals/decide', { form })]);
  const texts = await Promise.all(pages.map((p) => p.text()));
  assert.equal(texts.filter((t) => t.includes('role="status"><p>Created in Procore')).length, 1);
  assert.equal(created.length, 1);
  assert.deepEqual([created[0].by, created[0].saved.status, created[0].saved.reference], ['morgan@example.com', 'draft', proposal.id]);

  const after = await callTool(claude, 'get_proposals', {});
  assert.deepEqual([after.proposals[0].status, after.proposals[0].procore_id], ['created', 9500]);
});

/**
 * Routes for the approvals page. Every request needs a session whose email is on one
 * of the lists right now. Every change also needs the session's form token and must
 * come from this site, and every decision needs an approver.
 */
import { mayApprove, mayUseClaude } from '../auth/allowlist';
import { sameSecret, sha256 } from '../crypto';
import type { Env, Person } from '../env';
import { forgetSignIn } from '../procore/connection';
import { companyId, companyKey } from '../procore/environment';
import type { Services } from '../services';
import type { Vault } from '../vault/store';
import { approvalsPage } from './approvals-page';
import { clearCookie, readCookie, redirect } from './cookies';
import { htmlResponse, messagePage } from './html';
import { SESSION_COOKIE } from './login';

const MAX_FORM_BYTES = 4096;

const MESSAGES: Record<string, string> = {
  rejected: 'Rejected. Nothing was created.',
  resolved: 'Thanks, that is settled.',
  gone: 'That proposal was already decided.',
};

interface Session {
  idHash: string;
  person: Person;
  csrf: string;
}

async function currentSession(request: Request, env: Env, vault: Vault): Promise<Session | null> {
  const id = readCookie(request, SESSION_COOKIE);
  if (!id) return null;
  const idHash = await sha256(id);
  const session = await vault.session(idHash, Date.now());
  if (!session || !session.person.startsWith(`${companyKey(env)}-`)) return null;
  if (!mayApprove(session.email, env) && !mayUseClaude(session.email, env)) return null;
  return { idHash, person: { key: session.person, email: session.email }, csrf: session.csrf };
}

async function checkedForm(request: Request, session: Session): Promise<FormData | null> {
  if (request.headers.get('Origin') !== new URL(request.url).origin) return null;
  if (!(Number(request.headers.get('Content-Length') ?? Number.NaN) <= MAX_FORM_BYTES)) return null;
  const form = await request.formData();
  return (await sameSecret(String(form.get('csrf') ?? ''), session.csrf)) ? form : null;
}

const back = (message?: string) => redirect(`/approvals${message ? `?m=${message}` : ''}`);

export const APPROVAL_PATHS = ['/approvals', '/approvals/decide', '/approvals/resolve', '/procore/forget', '/logout'];

export type Background = Pick<ExecutionContext, 'waitUntil'>;

export async function handleApprovals(request: Request, env: Env, services: Services, background: Background): Promise<Response> {
  const { vault, proposals } = services;
  const { pathname, searchParams } = new URL(request.url);
  const session = await currentSession(request, env, vault);
  if (!session) {
    if (request.method === 'GET') return redirect('/login');
    // Browsers silently refuse to follow a form to Procore's sign-in page, so say what happened.
    return messagePage('You were signed out', 'Nothing was changed. Sign in and try again.', 403, { href: '/login', label: 'Sign in' });
  }
  const { person } = session;

  if (request.method === 'GET') {
    return pathname === '/approvals' ? show(env, services, session, MESSAGES[searchParams.get('m') ?? '']) : back();
  }
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const link = { href: '/approvals', label: 'Back to approvals' };
  const form = await checkedForm(request, session);
  if (!form) return messagePage('Please try again', 'This form has expired. Nothing was changed.', 403, link);
  if (pathname.startsWith('/approvals') && !mayApprove(person.email, env)) {
    return messagePage('You cannot approve here', `${person.email} is not on this server's list of approvers.`, 403, link);
  }
  const id = String(form.get('id') ?? '');
  const decision = form.get('decision');

  switch (pathname) {
    case '/approvals/decide': {
      if (decision === 'reject') return back((await proposals.reject(id, person)) ? 'rejected' : 'gone');
      if (decision !== 'approve') return back();
      const seen = String(form.get('seen') ?? '').split(',');
      const work = proposals.approve(id, person, seen);
      background.waitUntil(work); // finish even if the person closes the page or clicks twice
      return show(env, services, session, (await work).message);
    }
    case '/approvals/resolve': {
      if (decision !== 'found' && decision !== 'missing') return back();
      const done = await proposals.resolve(id, decision === 'found', person);
      return done ? back('resolved') : show(env, services, session, 'It is still being created, or was already settled. If it stays here, try again in two minutes.');
    }
    case '/procore/forget': {
      const revoked = await forgetSignIn(env, vault, person.key, services.fetcher);
      await vault.addAudit(Date.now(), person.email, 'removed their Procore sign-in', null);
      await vault.endSession(session.idHash);
      const text = revoked
        ? 'Your Procore sign-in was removed from this server.'
        : 'Your Procore sign-in was removed from this server, but Procore did not confirm that it ended there too. It runs out by itself.';
      const page = messagePage('Removed', text, 200, { href: '/login', label: 'Sign in again' });
      page.headers.append('Set-Cookie', clearCookie(SESSION_COOKIE));
      return page;
    }
    case '/logout':
      await vault.endSession(session.idHash);
      return redirect('/', [clearCookie(SESSION_COOKIE)]);
    default:
      return back();
  }
}

async function show(env: Env, services: Services, { person, csrf }: Session, message?: string): Promise<Response> {
  const canApprove = mayApprove(person.email, env);
  const [signIn, proposals, audit] = await Promise.all([
    services.vault.signIn(person.key),
    services.proposals.list(canApprove ? null : person.email),
    canApprove ? services.vault.audit(30) : [],
  ]);
  const procore = services.procoreFor(person);
  return htmlResponse(
    approvalsPage({
      email: person.email,
      csrf,
      environment: env.PROCORE_ENVIRONMENT,
      companyId: companyId(env),
      canApprove,
      signedIn: signIn !== null,
      creatingEnabled: services.proposals.creatingEnabled,
      proposals,
      audit,
      message,
      linkTo: ({ summary, recordId }) => (summary.kind === 'rfi' && !recordId ? null : procore.linkTo(summary.kind, summary.projectId, recordId ?? '')),
    }),
  );
}

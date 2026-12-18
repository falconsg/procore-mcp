/** The page where a person approves or rejects what Claude proposed. */
import { type DuplicateCheck, duplicatesForApprover, isOpen, type Proposal } from '../proposals/service';
import type { AuditRow, ProposalStatus } from '../vault/store';
import { escapeHtml, page } from './html';

export interface ApprovalsView {
  email: string;
  csrf: string;
  environment: string;
  companyId: string;
  /** False for people who may propose but not approve: they see their own proposals, without buttons. */
  canApprove: boolean;
  /** False when this person's Procore sign-in has ended. */
  signedIn: boolean;
  creatingEnabled: boolean;
  proposals: Proposal[];
  audit: AuditRow[];
  message?: string;
  /** Null when there is no page to open: an RFI whose id we never got. */
  linkTo: (proposal: Proposal) => string | null;
}

const time = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const e = (value: string | null | undefined) => escapeHtml(value ?? '');

const STATUS: Record<ProposalStatus, string> = {
  pending: 'Waiting',
  creating: 'Being created',
  created: 'Created',
  rejected: 'Rejected',
  failed: 'Refused by Procore',
  uncertain: 'Needs checking',
};
const KIND = { rfi: 'Draft RFI', note: 'Daily log note' } as const;

function buttons(view: ApprovalsView, action: string, options: { value?: string; label: string; primary?: boolean }[], hidden: Record<string, string> = {}): string {
  const fields = Object.entries({ csrf: view.csrf, ...hidden }).map(([name, value]) => `<input type="hidden" name="${name}" value="${e(value)}">`);
  return `<form method="post" action="${action}" class="actions">${fields.join('')}
${options
    .map((o) => `<button${o.primary ? ' class="primary"' : ''}${o.value ? ` name="decision" value="${o.value}"` : ''}>${e(o.label)}</button>`)
    .join('')}</form>`;
}

function link(view: ApprovalsView, proposal: Proposal, label: string): string {
  const href = view.linkTo(proposal);
  return href ? `<a href="${e(href)}">${e(label)}</a>` : e(label);
}

function duplicateNote({ found, complete }: DuplicateCheck): string {
  const incomplete = complete ? '' : '<p>There are too many similar records in Procore to check them all.</p>';
  if (!found.length) return incomplete ? `<div class="note">${incomplete}</div>` : '';
  return `<div class="note"><strong>This may already be in Procore:</strong>
<ul>${found.map((d) => `<li>${e(d.label)}</li>`).join('')}</ul>${incomplete}</div>`;
}

function decision(view: ApprovalsView, proposal: Proposal): string {
  const { id, status, summary, recordId } = proposal;
  if (status === 'pending') {
    if (!view.canApprove) return `${duplicateNote(proposal.duplicates)}<p class="soft">Waiting for an approver.</p>`;
    const duplicates = duplicatesForApprover(proposal);
    const approve = summary.kind === 'rfi' ? 'Approve and create draft' : 'Approve and add note';
    return `${duplicateNote(duplicates)}${proposal.note ? `<p class="soft">Last attempt: ${e(proposal.note)}.</p>` : ''}${buttons(
      view,
      '/approvals/decide',
      [
        { value: 'approve', label: duplicates.found.length ? `Not a duplicate. ${approve}` : approve, primary: true },
        { value: 'reject', label: 'Reject' },
      ],
      { id, seen: duplicates.found.map((d) => d.id).join(',') },
    )}`;
  }
  const where = summary.kind === 'rfi' ? `an RFI with <strong class="keep">${e(id)}</strong> as its reference` : `a note that ends with <strong class="keep">${e(id)}</strong>`;
  const look = link(view, proposal, 'Look in Procore');
  const title = status === 'creating' ? 'This is being created.' : recordId ? 'This record needs checking.' : 'This may or may not be in Procore.';
  const answers = recordId
    ? [{ value: 'found', label: 'It is correct' }, { value: 'missing', label: 'It is not there, or I deleted it' }]
    : [{ value: 'found', label: 'It is there and correct' }, { value: 'missing', label: 'It is not there' }];
  return `<div class="note"><strong>${title}</strong>
<p>${e(proposal.note)}</p><p>Nothing else can be created until this is settled. ${look} for ${where}${recordId ? ` (record ${e(recordId)})` : ''}.</p></div>
${view.canApprove ? buttons(view, '/approvals/resolve', answers, { id }) : ''}`;
}

function card(view: ApprovalsView, proposal: Proposal): string {
  const { summary: s, id } = proposal;
  return `<section class="card" id="${e(id)}">
<p class="soft small">${KIND[s.kind]}</p><h3>${e(s.title)}</h3>
<div class="text">${e(s.text)}</div>
<dl><dt>Project</dt><dd>${e(s.project)}</dd>${s.details.map(([label, value]) => `<dt>${e(label)}</dt><dd>${e(value)}</dd>`).join('')}
<dt>Proposed</dt><dd>through Claude by ${e(proposal.createdBy)}, ${time(proposal.created)}</dd><dt>Number</dt><dd>${e(id)}</dd></dl>
${decision(view, proposal)}</section>`;
}

function history(view: ApprovalsView, proposals: Proposal[]): string {
  if (!proposals.length) return '';
  const rows = proposals
    .map((p) => {
      const result = p.status === 'created' ? link(view, p, STATUS.created) : STATUS[p.status];
      return `<tr><td>${KIND[p.summary.kind]}: ${e(p.summary.kind === 'rfi' ? p.summary.title : p.summary.text.slice(0, 80))}<br><span class="soft small">${e(p.summary.project)}</span></td>
<td><span class="${p.status}">${result}</span>${p.note ? `<br><span class="soft small">${e(p.note)}.</span>` : ''}</td><td class="soft small">${e(p.decidedBy)}</td></tr>`;
    })
    .join('');
  return `<h2>Decided</h2><div class="card"><table><tr><th class="wide">What</th><th>Result</th><th>By</th></tr>${rows}</table></div>`;
}

export function approvalsPage(view: ApprovalsView): string {
  const open = view.proposals.filter(isOpen);
  const audit = view.audit
    .map((a) => `<tr><td class="keep">${time(a.at)}</td><td>${e(a.who)}</td><td>${e(a.action)}</td><td>${e(a.detail)}</td></tr>`)
    .join('');
  return page(
    'Approvals',
    `<div class="top"><div><h1>${view.canApprove ? 'Approvals' : 'Your proposals'}</h1><p class="soft">${view.environment === 'production' ? 'Live Procore' : 'Procore sandbox'}, company ${e(view.companyId)}, signed in as ${e(view.email)}</p></div>
${buttons(view, '/logout', [{ label: 'Sign out' }])}</div>
${view.message ? `<div class="done" role="status"><p>${e(view.message)}</p></div>` : ''}
${view.signedIn ? '' : '<div class="note"><p>Your Procore sign-in has ended. <a href="/login">Sign in again</a> to carry on, here and in Claude.</p></div>'}
${view.creatingEnabled ? '' : '<div class="note"><p>Creating records is switched off on this server, so nothing can be approved right now.</p></div>'}
<h2>${view.canApprove ? 'Waiting for you' : 'Waiting'}</h2>
${open.length ? open.map((p) => card(view, p)).join('') : '<div class="card"><p>Nothing is waiting. Proposals from Claude appear here.</p></div>'}
${history(view, view.proposals.filter((p) => !isOpen(p)))}
${audit ? `<details><summary>Activity</summary><div class="card small"><table><tr><th>Time</th><th>Who</th><th>Action</th><th>Number</th></tr>${audit}</table></div></details>` : ''}
<details><summary>Your Procore sign-in</summary><div class="card"><p>This server keeps an encrypted Procore sign-in for you. Claude reads Procore with it, and records you approve are created with it. Removing it stops both until you sign in again.</p>
${buttons(view, '/procore/forget', [{ label: 'Remove my Procore sign-in' }])}</div></details>`,
    false,
  );
}

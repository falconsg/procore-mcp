/** HTML for the consent, message and approvals pages. Everything dynamic is escaped; there is no script. */

export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const STYLE = `
  :root{color-scheme:light dark;--bg:#f5f6f8;--card:#fff;--ink:#17212b;--soft:#5a6672;--line:#d9dee4;--go:#1b5e8c;--go-ink:#fff;
    --warn-bg:#fff6dd;--warn-line:#e0b64a;--bad:#a32920;--good:#1d6b3f}
  @media (prefers-color-scheme:dark){:root{--bg:#11171d;--card:#1a222a;--ink:#e7ecf1;--soft:#9ba8b4;--line:#313c47;--go:#5aa5d6;--go-ink:#0c1a24;
    --warn-bg:#332a12;--warn-line:#8f7326;--bad:#f0897f;--good:#79c79a}}
  *{box-sizing:border-box}
  body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink);margin:0}
  main{max-width:780px;margin:0 auto;padding:40px 20px 64px}
  main.narrow{max-width:500px;padding-top:12vh}
  h1{font-size:1.6rem;line-height:1.25;margin:0 0 4px} h2{font-size:1.1rem;margin:36px 0 12px} h3{font-size:1rem;margin:0}
  p{margin:8px 0} a{color:var(--go)} .soft{color:var(--soft)} .small{font-size:.875rem}
  .card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:20px;margin:0 0 16px} .card>:first-child{margin-top:0} .card>:last-child{margin-bottom:0}
  .note{background:var(--warn-bg);border:1px solid var(--warn-line);border-radius:8px;padding:12px 14px;margin:12px 0}
  .note p{margin:4px 0} .note ul{margin:6px 0 0;padding-left:20px}
  .top{display:flex;justify-content:space-between;gap:16px;align-items:baseline;flex-wrap:wrap}
  .text{white-space:pre-wrap;overflow-wrap:anywhere;border-left:3px solid var(--line);padding:2px 0 2px 14px;margin:14px 0}
  dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:12px 0} dt{color:var(--soft)} dd{margin:0;overflow-wrap:anywhere}
  table{border-collapse:collapse;width:100%} th,td{text-align:left;padding:8px 12px 8px 0;border-top:1px solid var(--line);vertical-align:top;overflow-wrap:break-word} td:first-child{overflow-wrap:anywhere}
  th{font-weight:500;color:var(--soft);font-size:.875rem;border-top:0} .keep{white-space:nowrap} .wide{width:50%}
  form{display:inline} .actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px} .top .actions{margin-top:0}
  button{font:inherit;min-height:44px;padding:8px 18px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--ink);cursor:pointer}
  button.primary{background:var(--go);border-color:var(--go);color:var(--go-ink);font-weight:600}
  button:focus-visible,a:focus-visible{outline:3px solid var(--go);outline-offset:2px}
  .done{border:1px solid var(--line);border-left:4px solid var(--go);background:var(--card);border-radius:8px;padding:8px 14px;margin:16px 0}
  details{margin-top:24px} summary{cursor:pointer} details>.card{margin-top:12px}
  .created{color:var(--good)} .uncertain,.failed{color:var(--bad)}
  @media (max-width:600px){ /* one block per row instead of squeezed columns */
    main{padding-top:24px} button{padding:8px 14px} tr:has(th){display:none} tr{display:block;padding:10px 0;border-top:1px solid var(--line)} tr:nth-child(2){border-top:0}
    td{display:block;border:0;padding:0} td:empty{display:none}}`;

export function page(title: string, body: string, narrow = true): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main${narrow ? ' class="narrow"' : ''}>${body}</main></body></html>`;
}

/** Send a page that can't be framed, cached, or run scripts. */
export function htmlResponse(html: string, status = 200, headers = new Headers()): Response {
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('Referrer-Policy', 'same-origin');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  return new Response(html, { status, headers });
}

export function messagePage(title: string, message: string, status: number, link?: { href: string; label: string }): Response {
  const more = link ? `<p><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></p>` : '';
  return htmlResponse(page(title, `<div class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${more}</div>`), status);
}

export interface ConsentView {
  clientName: string;
  clientDomain?: string;
  redirectHost: string;
  redirectIsLoopback: boolean;
  handle: string;
}

export function consentPage(view: ConsentView): string {
  const name = escapeHtml(view.clientName);
  const origin = view.clientDomain
    ? `Published by <strong>${escapeHtml(view.clientDomain)}</strong>.`
    : 'This app registered itself, so its name is not verified.';
  const loopback = view.redirectIsLoopback
    ? '<p class="note"><strong>Access will go to an app on your own computer.</strong> Continue only if you just started connecting from it.</p>'
    : '';
  return page(
    `Allow ${view.clientName}?`,
    `<div class="card"><h1>Allow ${name} to use Procore?</h1>
<p>${origin} Access will be sent to <strong>${escapeHtml(view.redirectHost)}</strong>.</p>
${loopback}
<p>If you allow it, ${name} will be able to:</p>
<ul><li>read the projects, RFIs, submittals and daily logs that you can see</li><li>propose draft RFIs and daily log notes for a person to approve</li></ul>
<p class="soft">It cannot create, change or delete anything in Procore. You will sign in to Procore next.</p>
<form method="post" action="/authorize" class="actions">
<input type="hidden" name="handle" value="${escapeHtml(view.handle)}">
<button class="primary" name="decision" value="approve">Continue to Procore</button>
<button name="decision" value="deny">Cancel</button>
</form></div>`,
  );
}

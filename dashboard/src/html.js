// Page building. Every piece of text from the database or from Roblox goes
// through esc() before it touches the page, and the pages carry no JavaScript
// at all (the Content-Security-Policy forbids it). So a player who types
// "<script>" into an NPC chat only ever shows up as those exact characters.

export function esc(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Tagged template: values are escaped unless they are already-built HTML (raw()).
const RAW = Symbol('raw');
export const raw = (html) => ({ [RAW]: String(html) });

export function html(strings, ...values) {
  let out = '';
  strings.forEach((part, i) => {
    out += part;
    if (i < values.length) out += render(values[i]);
  });
  return raw(out);
}

function render(value) {
  if (Array.isArray(value)) return value.map(render).join('');
  if (value && typeof value === 'object' && RAW in value) return value[RAW];
  return esc(value);
}

export const toString = (value) => render(value);

// Norwegian time (Europe/Oslo), written as 19.12.2026 21:23.
const TIME_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Oslo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function when(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  try {
    const p = Object.fromEntries(TIME_FORMAT.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function ago(ms, now = Date.now()) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'no nettopp';
  if (s < 3600) return `${Math.floor(s / 60)} min sidan`;
  if (s < 86400) return `${Math.floor(s / 3600)} t sidan`;
  return `${Math.floor(s / 86400)} d sidan`;
}

export const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'x-robots-tag': 'noindex, nofollow',
  'cache-control': 'no-store',
  'strict-transport-security': 'max-age=31536000',
};

export function page(title, body, { loggedIn = true, status = 200, headers = {} } = {}) {
  const nav = loggedIn
    ? html`<nav>
        <a href="/">Oversikt</a>
        <a href="/security">Tryggleikslogg</a>
        <form method="post" action="/logout"><button type="submit">Logg ut</button></form>
      </nav>`
    : '';
  const doc = html`<!doctype html>
<html lang="nn">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title} · NPC-dashboard</title>
<link rel="stylesheet" href="/style.css">
</head>
<body>
<header><span class="brand">🦇 NPC-dashboard</span>${nav}</header>
<main>
${body}
</main>
</body>
</html>`;
  return new Response(toString(doc), {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, ...headers },
  });
}

export const CSS = `
:root { --bg:#0e0b0d; --panel:#181216; --line:#2d2228; --text:#e8dfe3; --dim:#9a8b92; --blood:#b3122e; --gold:#c9a45c; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
header { display:flex; align-items:center; justify-content:space-between; gap:16px; padding:12px 24px; background:#120d10; border-bottom:1px solid var(--line); flex-wrap:wrap; }
.brand { font-weight:700; letter-spacing:.5px; color:var(--gold); }
nav { display:flex; gap:16px; align-items:center; }
nav a { color:var(--text); text-decoration:none; }
nav a:hover { color:var(--gold); }
nav form { margin:0; }
button, input[type=submit] { background:var(--blood); color:#fff; border:0; border-radius:6px; padding:7px 14px; font:inherit; cursor:pointer; }
button:hover { filter:brightness(1.15); }
main { max-width:1200px; margin:0 auto; padding:24px; }
h1 { font-size:22px; margin:0 0 16px; }
h2 { font-size:17px; margin:28px 0 10px; color:var(--gold); }
h3 { font-size:16px; margin:0; }
a { color:var(--gold); }
.cards { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:12px; }
.card { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:14px 16px; }
.card .num { font-size:26px; font-weight:700; }
.card .label { color:var(--dim); font-size:13px; }
.bar { height:6px; background:var(--line); border-radius:3px; margin-top:8px; overflow:hidden; }
.bar span { display:block; height:100%; background:var(--blood); }
table { width:100%; border-collapse:collapse; background:var(--panel); border:1px solid var(--line); border-radius:10px; overflow:hidden; }
th, td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--line); vertical-align:top; }
th { color:var(--dim); font-weight:600; font-size:13px; background:#140f12; }
tr:last-child td { border-bottom:0; }
td.text { white-space:pre-wrap; word-break:break-word; }
.dim { color:var(--dim); }
.tag { display:inline-block; padding:1px 8px; border-radius:999px; font-size:12px; background:var(--line); }
.tag.bad { background:#4a1020; color:#ffb3c0; }
.tag.vampire { background:#4a1020; }
.tag.mortal { background:#1d2a33; }
.tag.game { background:#2f2a14; color:#f0dc9a; }
.tag.chat { background:#1d2a33; }
.npc { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:16px; margin-bottom:16px; }
.npc-head { display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:10px; }
.core { display:grid; grid-template-columns:max-content 1fr; gap:2px 14px; margin:0 0 12px; }
.core dt { color:var(--dim); }
.core dd { margin:0; white-space:pre-wrap; word-break:break-word; }
.beacon { color:var(--blood); letter-spacing:1px; white-space:nowrap; }
.filters { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
.filters a { text-decoration:none; padding:3px 10px; border:1px solid var(--line); border-radius:999px; color:var(--text); }
.filters a.on { border-color:var(--gold); color:var(--gold); }
.login { max-width:360px; margin:80px auto; background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:24px; }
.login input[type=password] { width:100%; padding:9px 10px; margin:8px 0 14px; background:#0e0b0d; color:var(--text); border:1px solid var(--line); border-radius:6px; font:inherit; }
.error { color:#ff8fa3; }
.chat { margin:8px 0 0; padding:0; list-style:none; }
.chat li { padding:4px 0; white-space:pre-wrap; word-break:break-word; }
.chat .who { color:var(--dim); margin-right:6px; }
.mind { margin:0 0 10px; }
.mind .who { color:var(--dim); margin-right:6px; }
.mind .thought { font-style:italic; white-space:pre-wrap; word-break:break-word; }
.npc h2 { font-size:14px; margin:16px 0 6px; }
${Array.from({ length: 21 }, (_, i) => `.bar span.w${i * 5} { width:${i * 5}%; }`).join('\n')}
`;

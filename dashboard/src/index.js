// NPC dashboard. A small website for the game owner only.
//
//   Owner's browser  --->  this Worker  --->  the NPC backend's database (D1)
//                                       --->  Roblox (to show player names)
//
// It only READS the database: every query here is a SELECT. It never calls
// Claude and cannot change anything in the game. Separate from the backend
// Worker on purpose, so the two can be changed and deployed independently.

import { checkPassword, clearSessionCookie, isLoggedIn, makeSessionCookie, passwordIsUsable } from './auth.js';
import { CSS, SECURITY_HEADERS, ago, esc, html, page, raw, when } from './html.js';
import { REPUTE, STANDING_WORDS, standingOf } from './repute.js';
import { HATE, hatreds, isOutlaw } from './feuds.js';

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const KIND = /^[a-z_]{1,40}$/;
const ROBLOX_ID = /^\d{1,19}$/;

// Which of the player's saves a world is. The game names a world "s_<player>" for the first save and "s_<player>_<n>" for
// later ones; "_0" is the scratch world it uses when it could not read which save the player was in. '' for any other name.
// A world whose name ends "_sky" is a True Sky God save: its villagers are told another world book (src/lore.js in the
// backend, which reads the same ending; test/dashboard.test.js holds the two together). '' for the ordinary book.
export const loreOf = (sessionId) => (String(sessionId).endsWith('_sky') ? 'sky' : '');
const LORE_NAMES = { sky: 'Himmelgud-soga' };

export function saveOf(sessionId, playerId) {
  const id = String(sessionId).replace(/_sky$/, ''), base = `s_${playerId}`;
  if (id === base) return 'Save 1';
  if (!id.startsWith(base + '_')) return '';
  const n = id.slice(base.length + 1);
  if (n === '0') return 'Utan save (naudverd)';
  return /^\d{1,6}$/.test(n) ? `Save ${n}` : '';
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (error) {
      console.error('unhandled', error && error.stack ? error.stack : error);
      return new Response('Noko gjekk gale.', { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS } });
    }
  },
};

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (path === '/style.css') {
    return new Response(CSS, { headers: { 'content-type': 'text/css; charset=utf-8', ...SECURITY_HEADERS, 'cache-control': 'public, max-age=3600' } });
  }
  if (path === '/robots.txt') {
    return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain', ...SECURITY_HEADERS } });
  }

  if (!passwordIsUsable(env.DASHBOARD_PASSWORD)) {
    // Fail closed: no password set means nobody gets in.
    return page('Ikkje sett opp', html`<h1>Dashboardet er ikkje sett opp</h1><p>DASHBOARD_PASSWORD manglar.</p>`, { loggedIn: false, status: 503 });
  }

  if (method === 'POST' && !sameOrigin(request, url)) return new Response('Forbidden', { status: 403, headers: SECURITY_HEADERS });

  if (path === '/login') {
    if (method === 'GET') return loginPage();
    if (method === 'POST') return handleLogin(request, env);
    return methodNotAllowed();
  }
  if (path === '/logout' && method === 'POST') {
    return redirect('/login', { 'set-cookie': clearSessionCookie() });
  }

  if (!(await isLoggedIn(request, env.DASHBOARD_PASSWORD))) return redirect('/login');
  if (method !== 'GET') return methodNotAllowed();

  if (path === '/') return overview(env);
  if (path === '/security') return securityPage(env, url);
  const match = path.match(/^\/s\/([^/]+)$/);
  if (match) {
    const sessionId = match[1];
    if (SESSION_ID.test(sessionId)) return sessionPage(env, sessionId);
  }
  return page('Ikkje funne', html`<h1>Ikkje funne</h1><p><a href="/">Tilbake til oversikta</a></p>`, { status: 404 });
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

function loginPage(error = '') {
  return page('Logg inn', html`
    <form class="login" method="post" action="/login">
      <h1>Logg inn</h1>
      ${error ? html`<p class="error">${error}</p>` : ''}
      <label for="pw">Passord</label>
      <input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
      <button type="submit">Logg inn</button>
    </form>`, { loggedIn: false, status: error ? 401 : 200 });
}

async function handleLogin(request, env) {
  let password = '';
  try {
    const form = await request.formData();
    password = String(form.get('password') || '');
  } catch {
    password = '';
  }
  if (await checkPassword(password, env.DASHBOARD_PASSWORD)) {
    return redirect('/', { 'set-cookie': await makeSessionCookie(env.DASHBOARD_PASSWORD) });
  }
  // Not written to the database: strangers must not be able to fill it up.
  console.warn('dashboard: wrong password');
  await new Promise((resolve) => setTimeout(resolve, 800));
  return loginPage('Feil passord.');
}

// Blocks forms posted from other websites. Browsers send "Sec-Fetch-Site",
// which is the reliable signal; "Origin" can be the word "null" for a normal
// form on this very site (it is with a strict referrer policy), so it is only
// used when the browser does not send Sec-Fetch-Site.
function sameOrigin(request, url) {
  const site = request.headers.get('sec-fetch-site');
  if (site) return site === 'same-origin' || site === 'none';
  const origin = request.headers.get('origin');
  return !origin || origin === url.origin;
}

const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { location: to, ...SECURITY_HEADERS, ...headers } });
const methodNotAllowed = () => new Response('Method not allowed', { status: 405, headers: SECURITY_HEADERS });

// ---------------------------------------------------------------------------
// Player names from Roblox (shown only, never stored)
// ---------------------------------------------------------------------------

async function robloxNames(playerIds) {
  const ids = [...new Set(playerIds.filter((id) => ROBLOX_ID.test(String(id))))].slice(0, 100);
  if (ids.length === 0) return new Map();
  try {
    const response = await fetch('https://users.roblox.com/v1/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userIds: ids.map(Number), excludeBannedUsers: false }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return new Map();
    const data = await response.json();
    const names = new Map();
    for (const user of Array.isArray(data && data.data) ? data.data : []) {
      if (user && user.id !== undefined && typeof user.name === 'string') {
        const display = typeof user.displayName === 'string' && user.displayName !== user.name ? `${user.displayName} (@${user.name})` : `@${user.name}`;
        names.set(String(user.id), display.slice(0, 80));
      }
    }
    return names;
  } catch {
    return new Map();
  }
}

function playerLabel(playerId, names) {
  const name = names.get(String(playerId));
  return name ? html`${name} <span class="dim">${playerId}</span>` : html`<span class="dim">Spelar</span> ${playerId}`;
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

const todayUtc = () => new Date().toISOString().slice(0, 10);

// Millionths of a dollar, as the backend counts them, written as dollars.
const dollars = (microUsd, decimals) => `$${((Number(microUsd) || 0) / 1e6).toFixed(decimals)}`;

// A whole number with spaces between the thousands.
const big = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
// What the paid Workers plan includes each month for the database.
const DB_INCLUDED = { read: 25e9, written: 50e6 };

// How a god answered a prayer, in the words of the page.
const ANSWER_WORDS = { granted: 'innfridd', sign: 'fekk eit teikn', spoke: 'guden svara', punished: 'straffa', refused: 'fekk nei', dream: 'guden kom i ein draum' };

async function overview(env) {
  const now = Date.now();
  const today = todayUtc();
  const [globalRow, thinkRow, spendRows, waitingRow, activeRow, sessionRows, memoryRow, securityCount, recentSecurity, useRows] = await Promise.all([
    env.DB.prepare("SELECT day, count FROM rate_limits WHERE key = 'global'").first(),
    env.DB.prepare("SELECT day, count FROM rate_limits WHERE key = 'think_global'").first(),
    env.DB.prepare('SELECT day, purpose, calls, micro_usd FROM spend WHERE day >= ? ORDER BY day DESC').bind(`${today.slice(0, 7)}-01`).all(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM prayers WHERE answer IS NULL').first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE 'p:%' AND day = ?").bind(today).first(),
    env.DB.prepare(
      `SELECT s.id, s.player_id, s.created_at, s.last_seen, s.ended_at,
              (SELECT COUNT(*) FROM npcs n WHERE n.session_id = s.id) AS npc_count,
              (SELECT COUNT(*) FROM memories m WHERE m.session_id = s.id) AS memory_count
       FROM sessions s ORDER BY s.last_seen DESC LIMIT 200`,
    ).all(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM memories').first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM security_log WHERE at > ?').bind(now - 86400000).first(),
    env.DB.prepare('SELECT at, kind, detail, session_id, player_id FROM security_log ORDER BY id DESC LIMIT 8').all(),
    // (an older backend has no such table yet)
    env.DB.prepare('SELECT day, kind, requests, rows_read, rows_written FROM db_use WHERE day >= ? ORDER BY day DESC').bind(`${today.slice(0, 7)}-01`).all().catch(() => ({ results: [] })),
  ]);

  const sessions = sessionRows.results;
  const names = await robloxNames(sessions.map((s) => s.player_id));
  const calls = globalRow && globalRow.day === today ? globalRow.count : 0;
  const cap = Number(env.GLOBAL_DAILY) > 0 ? Number(env.GLOBAL_DAILY) : 20000;
  const percent = Math.min(100, Math.round((calls / cap) * 100));
  const thoughts = thinkRow && thinkRow.day === today ? thinkRow.count : 0;

  // What Claude has really cost: the backend writes it down call by call.
  const budget = Number(env.MONTHLY_BUDGET_USD) > 0 ? Number(env.MONTHLY_BUDGET_USD) : 200;
  const spentMicro = spendRows.results.reduce((sum, r) => sum + r.micro_usd, 0);
  const spentPercent = Math.min(100, Math.round((spentMicro / (budget * 1e6)) * 100));
  const days = new Map();
  for (const r of spendRows.results) {
    if (!days.has(r.day)) days.set(r.day, { day: r.day, total: 0 });
    days.get(r.day)[r.purpose] = r;
    days.get(r.day).total += r.micro_usd;
  }
  const cell = (row) => html`<td>${row ? row.calls : 0}</td>
        <td>${dollars(row ? row.micro_usd : 0, 4)}</td>`;

  // What the game's calls have cost the database: the backend writes down one call in ten, counted for ten.
  const use = new Map();
  const month = { read: 0, written: 0 };
  for (const r of useRows.results) {
    if (!use.has(r.day)) use.set(r.day, { day: r.day, requests: 0, read: 0, written: 0 });
    const d = use.get(r.day);
    d[r.kind] = r;
    d.requests += r.requests; d.read += r.rows_read; d.written += r.rows_written;
    month.read += r.rows_read; month.written += r.rows_written;
  }
  const each = (row) => (row && row.requests > 0 ? big(row.rows_read / row.requests) : html`<span class="dim">ingen</span>`);
  const share = (n, of) => (n / of < 0.001 ? 'under 0,1' : (100 * n / of).toFixed(1).replace('.', ','));

  const body = html`
    <h1>Oversikt</h1>
    <div class="cards">
      <div class="card"><div class="num">${dollars(spentMicro, 2)}</div><div class="label">Brukt på Claude denne månaden av $${budget} (${spentPercent} %)</div>
        <div class="bar"><span class="w${Math.round(spentPercent / 5) * 5}"></span></div></div>
      <div class="card"><div class="num">${thoughts}</div><div class="label">Tankar i dag (landsbyfolk som tenkjer sjølve)</div></div>
      <div class="card"><div class="num">${calls}</div><div class="label">Claude-kall i dag av ${cap} (${percent} %), samtalar og minne</div>
        <div class="bar"><span class="w${Math.round(percent / 5) * 5}"></span></div></div>
      <div class="card"><div class="num">${waitingRow ? waitingRow.n : 0}</div><div class="label">Bøner som ventar på svar frå ein gud</div></div>
      <div class="card"><div class="num">${activeRow ? activeRow.n : 0}</div><div class="label">Spelarar som har prata i dag</div></div>
      <div class="card"><div class="num">${sessions.length}</div><div class="label">Spelar-verder (ei for kvar save)</div></div>
      <div class="card"><div class="num">${memoryRow ? memoryRow.n : 0}</div><div class="label">Minne lagra hos NPC-ar (små ting dei såg gløymer dei etter to timar)</div></div>
      <div class="card"><div class="num">${securityCount ? securityCount.n : 0}</div><div class="label">Tryggleiks-hendingar siste 24 t</div></div>
    </div>

    <h2>Spelarar</h2>
    ${sessions.length === 0 ? html`<p class="dim">Ingen spelarar enno.</p>` : html`
    <table>
      <tr><th>Spelar</th><th>Save</th><th>Sist aktiv</th><th>NPC-ar</th><th>Minne</th><th>Starta</th><th>Status</th></tr>
      ${sessions.map((s) => html`<tr>
        <td><a href="/s/${encodeURIComponent(s.id)}">${playerLabel(s.player_id, names)}</a></td>
        <td>${saveOf(s.id, s.player_id) || html`<span class="dim">–</span>`}${loreOf(s.id) ? html` <span class="tag">${LORE_NAMES[loreOf(s.id)]}</span>` : ''}</td>
        <td>${ago(s.last_seen, now)}</td>
        <td>${s.npc_count}</td>
        <td>${s.memory_count}</td>
        <td class="dim">${when(s.created_at)}</td>
        <td>${s.ended_at ? html`<span class="tag">avslutta</span>` : html`<span class="tag game">open</span>`}</td>
      </tr>`)}
    </table>`}

    <h2>Kostnad per dag denne månaden</h2>
    ${days.size === 0 ? html`<p class="dim">Ingenting brukt enno denne månaden.</p>` : html`
    <table>
      <tr><th>Dag</th><th>Tankar</th><th>Kosta</th><th>Svar i samtale</th><th>Kosta</th><th>Minne etter samtale</th><th>Kosta</th><th>Natt (det dei kjem til å tru)</th><th>Kosta</th><th>Verdsboka</th><th>Kosta</th><th>Soga til slutt</th><th>Kosta</th><th>Ærend til historia</th><th>Kosta</th><th>Bygda (bygg og born)</th><th>Kosta</th><th>Kveldane (skald, kviskring, steinar)</th><th>Kosta</th><th>I alt</th></tr>
      ${[...days.values()].map((d) => html`<tr>
        <td>${d.day}</td>
        ${cell(d.think)}
        ${cell(d.talk)}
        ${cell(d.memory)}
        ${cell(d.night)}
        ${cell(d.book)}
        ${cell(d.telling)}
        ${cell(d.errand)}
        ${cell(d.village)}
        ${cell(d.evening)}
        <td>${dollars(d.total, 4)}</td>
      </tr>`)}
    </table>`}

    <h2>Databasen</h2>
    ${use.size === 0 ? html`<p class="dim">Ingenting talt enno denne månaden.</p>` : html`
    <p>Denne månaden har spelet lese om lag <b>${big(month.read)}</b> rader (${share(month.read, DB_INCLUDED.read)} % av dei 25 milliardane som er med i planen)
      og skrive om lag <b>${big(month.written)}</b> (${share(month.written, DB_INCLUDED.written)} % av dei 50 millionane).
      <span class="dim">Tala er overslag: eitt av ti kall blir talt, og talt for ti. Denne nettsida sine eigne oppslag er ikkje med.</span></p>
    <table>
      <tr><th>Dag</th><th>Kall frå spelet</th><th>Rader lesne</th><th>Rader skrivne</th><th>Lesne per tanke</th><th>Lesne per svar i samtale</th><th>Lesne per bøneliste</th></tr>
      ${[...use.values()].map((d) => html`<tr>
        <td>${d.day}</td>
        <td>${big(d.requests)}</td>
        <td>${big(d.read)}</td>
        <td>${big(d.written)}</td>
        <td>${each(d.think)}</td>
        <td>${each(d.talk)}</td>
        <td>${each(d.prayers)}</td>
      </tr>`)}
    </table>`}

    <h2>Siste tryggleiks-hendingar</h2>
    ${securityTable(recentSecurity.results, names)}
    <p><a href="/security">Sjå heile loggen →</a></p>`;
  return page('Oversikt', body);
}

function securityTable(events, names = new Map()) {
  if (events.length === 0) return html`<p class="dim">Ingenting her. Bra.</p>`;
  return html`<table>
    <tr><th>Når</th><th>Type</th><th>Detalj</th><th>Spelar</th></tr>
    ${events.map((e) => html`<tr>
      <td class="dim">${when(e.at)}</td>
      <td><span class="tag ${e.kind === 'safety_break' ? 'bad' : ''}">${e.kind}</span></td>
      <td class="text">${e.detail}</td>
      <td>${e.session_id ? html`<a href="/s/${encodeURIComponent(e.session_id)}">${e.player_id ? playerLabel(e.player_id, names) : e.session_id}</a>` : html`<span class="dim">${e.player_id || 'ukjend'}</span>`}</td>
    </tr>`)}
  </table>`;
}

async function securityPage(env, url) {
  const kindParam = url.searchParams.get('kind') || '';
  const kind = KIND.test(kindParam) ? kindParam : '';
  const [kinds, rows] = await Promise.all([
    env.DB.prepare('SELECT kind, COUNT(*) AS n FROM security_log GROUP BY kind ORDER BY n DESC LIMIT 50').all(),
    kind
      ? env.DB.prepare('SELECT at, kind, detail, session_id, player_id FROM security_log WHERE kind = ? ORDER BY id DESC LIMIT 500').bind(kind).all()
      : env.DB.prepare('SELECT at, kind, detail, session_id, player_id FROM security_log ORDER BY id DESC LIMIT 500').all(),
  ]);
  const names = await robloxNames(rows.results.map((r) => r.player_id).filter(Boolean));
  const body = html`
    <h1>Tryggleikslogg</h1>
    <p class="dim">Feil førespurnader, spelarar som prøver andre sine verder, for mange meldingar, og NPC-ar som bryt rolla for å stoppe noko farleg (safety_break).</p>
    <div class="filters">
      <a href="/security" class="${kind ? '' : 'on'}">Alle</a>
      ${kinds.results.map((k) => html`<a href="/security?kind=${encodeURIComponent(k.kind)}" class="${k.kind === kind ? 'on' : ''}">${k.kind} (${k.n})</a>`)}
    </div>
    ${securityTable(rows.results, names)}`;
  return page('Tryggleikslogg', body);
}

const KEEPER_WORDS = { skald: 'skald', chronicler: 'krønikeskrivar', seer: 'spåkone' };
// What a villager did because of a talk (the backend's errands.js keeps the keys).
// Errands a villager made up for the story screen (the backend's story-errands.js).
const STORY_STEP_WORDS = { go: 'gå til ein stad', talk: 'snakke med nokon', watch: 'halde vakt', look: 'leite', deed: 'ei gjerning', choice: 'eit val' };
// (what the player chose at the end of an errand, in the AI's own words for that option)
const errandChoiceNn = (e) => {
  let options = [];
  try { options = JSON.parse(e.end_parts || '{}').options || []; } catch { options = []; }
  const text = e.end_option ? options[e.end_option - 1] : '';
  return text ? html` <span class="dim">spelaren valde: «${text}»</span>` : '';
};
const storyShapeNn = (shape) => String(shape || '').split(',').filter(Boolean).map((k) => STORY_STEP_WORDS[k] || k).join(', så ');
const modelNn = (model) => (String(model).includes('haiku') ? 'den vesle (Haiku)' : String(model).includes('opus') ? 'den store (Opus)' : String(model));
const ERRAND_STATE_WORDS = { open: 'held på', done: 'gjort', broken: 'vart ikkje noko av', stood_up: 'venta forgjeves', dropped: 'avløyst av noko nytt' };
const DEED_WORDS_NN = {
  insult: 'fornærme', mock: 'håne', shove: 'dytte', threaten: 'true', spit_on: 'spytte på', throw_at: 'kaste noko på', help: 'hjelpe',
  give: 'gje noko til', feed: 'gje mat til', comfort: 'trøyste', embrace: 'klemme', kiss: 'kysse',
};
const placeNn = (id) => String(id).replace(/^the_/, '').replace(/_/g, ' ');
function errandStepNn(step, whoIs) {
  const who = step.with ? whoIs(step.with) : '';
  const at = step.at ? placeNn(step.at) : '';
  switch (step.do) {
    case 'follow': return `følgje ${who}`;
    case 'wait': return at ? `vente på ${who} ved ${at}` : `vente her på ${who}`;
    case 'lead': return `vise ${who} vegen til ${at}`;
    case 'fetch': return `hente ${who}`;
    case 'cry_out': return 'rope om hjelp';
    case 'kill': return `drepe ${who}`;
    case 'talk_to': return `gå med bod til ${who}`;
    case 'stroll': return at ? `gå til ${at}` : 'gå sin veg';
    case 'work': return 'gå tilbake til arbeidet';
    case 'rest': return 'setje seg og kvile';
    case 'go_home': return 'gå heim';
    case 'hide': return 'gøyme seg';
    case 'kneel': return 'knele';
    case 'flee': return 'springe unna';
    case 'attack': return `gå laus på ${who}`;
    case 'act': return `${DEED_WORDS_NN[step.deed] || 'gjere noko med'} ${who}`;
    default: return String(step.do || '');
  }
}
function errandNn(text, whoIs) {
  try {
    const steps = JSON.parse(text);
    if (!Array.isArray(steps)) return '';
    const bound = steps[0] && typeof steps[0] === 'object' && (steps[0].bound === 'blood' || steps[0].bound === 'god') ? 'under tvang: ' : '';
    return bound + steps.filter((s) => s && typeof s === 'object').map((s) => errandStepNn(s, whoIs)).join(', så ');
  } catch { return ''; }
}
const GATHER_WORDS = { thing: 'ting', burial: 'gravferd', feast: 'gilde' };
// What the village builds and who is born in it (the backend's village.js; the game's VillageWorks and VillageKin).
const WORK_WORDS = { shrine: 'heilagdom', temple: 'hov', stave_temple: 'stavhov', house: 'hus', stalls: 'marknadsbuer' };
const MATERIAL_WORDS = { timber: 'tømmer', stone: 'stein', turf: 'torv' };
const PAIR_WORDS = { fond: 'glade i kvarandre', promised: 'trulova', wed: 'gifte' };
const YOUNG_WORDS = { babe: 'spedbarn', child: 'barn', youth: 'ungdom', due: 'snart vaksen' };
const GOD_NAMES = { odin: 'Odin', thor: 'Tor', freyja: 'Frøya', loki: 'Loke', heimdall: 'Heimdall', hel: 'Hel' };
// The rows of one part of the village's state, or none when it is missing or cannot be read.
function villagePart(rows, part, key) {
  const row = rows.find((r) => r.part === part);
  if (!row) return [];
  try {
    const list = JSON.parse(row.state)[key];
    return Array.isArray(list) ? list.filter((x) => x && typeof x === 'object') : [];
  } catch {
    return [];
  }
}
const VERDICT_WORDS = { outlawed: 'fredlaus', fined: 'bot', cleared: 'frikjend' };
// The skald's telling by the fire (the backend's evening.js): the lines, and what listeners called out after which of them.
const EVENING_WORDS = { deed: 'om det som har hendt', riddle: 'ei gåte', old_tale: 'eit gammalt sagn' };
function eveningText(e, whoIs) {
  const read = (text) => { try { const v = JSON.parse(text); return Array.isArray(v) ? v : []; } catch { return []; } };
  const calls = read(e.calls);
  return read(e.lines).flatMap((line, i) => [String(line), ...calls.filter((c) => c && c.after === i + 1).map((c) => `    ${whoIs(c.who)}: ${c.say}`)]).join('\n');
}

// How somebody died (the backend's deaths.js: the game says it once, their own memories go, their kin remember).
// deaths.forgot while the game still holds a death (the backend's HELD in src/deaths.js): nothing is deleted yet.
const HELD = -1;
const DEATH_WORDS = {
  age: 'alderdom', sickness: 'sjukdom', killed: 'drepen', god: 'slegen ned av ein gud', blood: 'tømd for blod', sun: 'brend av sola',
  stake: 'påle gjennom hjartet', hunter: 'drepen av jegerar', fire: 'eld', beast: 'eit dyr', cold: 'kulde', drowned: 'drukna',
  fell: 'eit fall', storm: 'uvêret', hunger: 'svolt', childbed: 'i barsel', unknown: 'ingen veit',
};

const NOT_PEOPLE = ['self', 'village', 'nobody', 'player', ''];

function beacon(importance) {
  const n = Math.max(0, Math.min(10, Number(importance) || 0));
  return '●'.repeat(n) + '○'.repeat(10 - n);
}

function coreList(coreText) {
  let core;
  try {
    core = JSON.parse(coreText);
  } catch {
    return html`<p class="dim">(kunne ikkje lese kjernen)</p>`;
  }
  const entries = core && typeof core === 'object' && !Array.isArray(core) ? Object.entries(core) : [];
  if (entries.length === 0) return html`<p class="dim">(ingen kjerne lagra)</p>`;
  return html`<dl class="core">${entries.map(([key, value]) => html`<dt>${key}</dt><dd>${typeof value === 'object' ? JSON.stringify(value) : value}</dd>`)}</dl>`;
}

const CASE_ENDINGS = { staked: 'påla gjennom hjartet', banished: 'driven ut av dalen', spared: 'spart' };
// (the game's own sentences, as JSON in accusations.proofs)
function proofList(text) {
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) ? list.filter((p) => typeof p === 'string') : [];
  } catch { return []; }
}

async function sessionPage(env, sessionId) {
  const session = await env.DB.prepare('SELECT id, player_id, created_at, last_seen, ended_at FROM sessions WHERE id = ?').bind(sessionId).first();
  if (!session) return page('Ikkje funne', html`<h1>Fann ikkje denne spelar-verda</h1><p><a href="/">Tilbake</a></p>`, { status: 404 });

  // (the newest tables may be missing in an old database: then that part of the page is empty, the rest still shows)
  const none = () => ({ results: [] });
  const [npcs, memories, turns, security, minds, faith, prayers, tellings, talks, held, gatherings, gone, happenings, pages, sagas, errands, echoes, regards, storyErrands, villageRows, deaths, accusations, evenings, stones] = await Promise.all([
    env.DB.prepare('SELECT npc_id, name, kind, core, created_at FROM npcs WHERE session_id = ? ORDER BY name').bind(sessionId).all(),
    env.DB.prepare(
      `SELECT id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at FROM memories
       WHERE session_id = ? ORDER BY id DESC LIMIT 2000`,
    ).bind(sessionId).all(),
    env.DB.prepare('SELECT npc_id, role, text, created_at FROM turns WHERE session_id = ? ORDER BY id LIMIT 500').bind(sessionId).all(),
    env.DB.prepare('SELECT at, kind, detail, session_id, player_id FROM security_log WHERE session_id = ? ORDER BY id DESC LIMIT 50').bind(sessionId).all(),
    env.DB.prepare('SELECT npc_id, mood, thought, game_day, updated_at FROM minds WHERE session_id = ?').bind(sessionId).all(),
    env.DB.prepare('SELECT npc_id, god, level FROM faith WHERE session_id = ? ORDER BY level DESC, god').bind(sessionId).all(),
    env.DB.prepare('SELECT id, npc_id, god, kind, words, game_day, answer FROM prayers WHERE session_id = ? ORDER BY id DESC LIMIT 500').bind(sessionId).all(),
    env.DB.prepare(
      `SELECT speaker AS npc_id, listener, about, say, reply, importance, told_on FROM tellings
       WHERE session_id = ? ORDER BY id DESC LIMIT 500`,
    ).bind(sessionId).all(),
    env.DB.prepare('SELECT npc_id, speaker FROM talks WHERE session_id = ?').bind(sessionId).all(),
    env.DB.prepare('SELECT npc_id, about, belief, mood, game_day FROM beliefs WHERE session_id = ? ORDER BY game_day DESC, updated_at DESC').bind(sessionId).all().catch(none),
    env.DB.prepare('SELECT id, kind, about, game_day, state, verdict, present, created_at FROM gatherings WHERE session_id = ? ORDER BY id DESC LIMIT 100').bind(sessionId).all().catch(none),
    env.DB.prepare('SELECT npc_id, game_day FROM gone WHERE session_id = ?').bind(sessionId).all().catch(none),
    env.DB.prepare('SELECT kind, title, text, place, weight, far, game_day FROM happenings WHERE session_id = ? ORDER BY id DESC LIMIT 60').bind(sessionId).all().catch(none),
    env.DB.prepare("SELECT npc_id, keeper, part, title, text, game_day FROM pages WHERE session_id = ? AND text != '' ORDER BY id DESC LIMIT 200").bind(sessionId).all().catch(none),
    env.DB.prepare("SELECT teller, title, origin, days, ending, game_day FROM sagas WHERE session_id = ? AND title != '' ORDER BY id DESC LIMIT 5").bind(sessionId).all().catch(none),
    env.DB.prepare('SELECT npc_id, asker, steps, state, game_day FROM errands WHERE session_id = ? ORDER BY id DESC LIMIT 40').bind(sessionId).all().catch(none),
    env.DB.prepare('SELECT prayer_id, thought FROM prayer_echoes WHERE session_id = ?').bind(sessionId).all().catch(none),
    env.DB.prepare('SELECT npc_id, about, level FROM regards WHERE session_id = ?').bind(sessionId).all().catch(none),
    env.DB.prepare('SELECT e.npc_id, e.game_day, e.title, e.blurb, e.shape, e.model, e.state, e.why, e.micro_usd, x.state AS end_state, x.option AS end_option, x.parts AS end_parts FROM story_errands e LEFT JOIN story_errand_ends x ON x.errand_id = e.id WHERE e.session_id = ? ORDER BY e.id DESC LIMIT 40').bind(sessionId).all().catch(none),
    env.DB.prepare('SELECT part, game_day, state FROM village WHERE session_id = ?').bind(sessionId).all().catch(none),
    env.DB.prepare(
      `SELECT npc_id, name, game_day, how, killer, thing, age, kind, forgot, mourners, heirs, created_at FROM deaths
       WHERE session_id = ? ORDER BY game_day DESC, created_at DESC LIMIT 200`,
    ).bind(sessionId).all().catch(none),
    env.DB.prepare('SELECT accused, accuser, proofs, verdict, truth, ending, against, stood_for, game_day FROM accusations WHERE session_id = ? ORDER BY gathering_id DESC LIMIT 20').bind(sessionId).all().catch(none),
    env.DB.prepare("SELECT npc_id, game_day, form, title, lines, calls, about, heard FROM evenings WHERE session_id = ? AND title != '' ORDER BY game_day DESC LIMIT 40").bind(sessionId).all().catch(none),
    env.DB.prepare("SELECT npc_id, name, line, words, game_day FROM stones WHERE session_id = ? AND line != '' ORDER BY created_at DESC LIMIT 60").bind(sessionId).all().catch(none),
  ]);
  const names = await robloxNames([session.player_id]);
  const works = villagePart(villageRows.results, 'works', 'works');
  const couples = villagePart(villageRows.results, 'kin', 'pairs');
  const young = villagePart(villageRows.results, 'kin', 'young');
  const grownUp = villagePart(villageRows.results, 'grown', 'grown');

  // Villagers speak of each other and of the player by id; the page says who.
  const villagerNames = new Map(npcs.results.map((n) => [n.npc_id, n.name]));
  const whoIs = (id) => (String(id) === String(session.player_id) ? 'spelaren' : villagerNames.get(id) || id);
  // (voices.js i backend: det ein gud sa i hovudet på nokon eller i ein draum, dei 40 nyaste)
  const voices = memories.results.filter((m) => m.source === 'chat' && (m.event_type === 'god_voice' || m.event_type === 'god_dream')).slice(0, 40);

  const byNpc = (rows) => {
    const map = new Map();
    for (const row of rows) {
      if (!map.has(row.npc_id)) map.set(row.npc_id, []);
      map.get(row.npc_id).push(row);
    }
    return map;
  };
  const memoriesBy = byNpc(memories.results);
  const turnsBy = byNpc(turns.results);
  const mindOf = new Map(minds.results.map((m) => [m.npc_id, m]));
  const talkWith = new Map(talks.results.map((t) => [t.npc_id, t.speaker]));
  const faithBy = byNpc(faith.results);
  const regardsBy = byNpc(regards.results);
  const prayersBy = byNpc(prayers.results);
  const echoOf = new Map(echoes.results.map((e) => [e.prayer_id, e.thought]));
  const tellingsBy = byNpc(tellings.results);
  const waiting = prayers.results.filter((p) => p.answer === null).length;
  const heldBy = byNpc(held.results);
  const goneOn = new Map(gone.results.map((g) => [g.npc_id, g.game_day]));
  // Whom each living villager hates enough to kill (the backend's feuds.js; it looks at the newest eight gatherings).
  const livingIds = npcs.results.map((n) => n.npc_id).filter((id) => !goneOn.has(id));
  const feudPast = gatherings.results.slice(0, 8).map((g) => ({ kind: g.kind, about: g.about, state: g.state, verdict: g.verdict || '', at: g.created_at }));
  const feudDead = deaths.results.filter((d) => goneOn.has(d.npc_id)).map((d) => ({ npcId: d.npc_id, how: d.how, killer: d.killer || '', at: d.created_at }));
  const feuds = livingIds.flatMap((npcId) => hatreds({
    rows: memories.results.filter((m) => m.npc_id === npcId), self: npcId, dead: feudDead, past: feudPast, living: livingIds, now: Date.now(),
  }).map((f) => ({ npcId, ...f, outlaw: isOutlaw(feudPast, f.about) })));
  const diedOf = new Map(deaths.results.map((d) => [d.npc_id, d]));

  // How the village as a whole looks at the player, and at any god or stranger it remembers.
  const today = Math.max(0, ...minds.results.map((m) => m.game_day), ...memories.results.map((m) => m.game_day));
  const others = new Set([String(session.player_id)]);
  for (const row of [...memories.results, ...held.results]) {
    if (!villagerNames.has(row.about) && !NOT_PEOPLE.includes(String(row.about))) others.add(String(row.about));
  }
  const standings = [...others].map((id) => ({ id, standing: standingOf(memories.results, held.results, id, today) }))
    .filter((s) => s.standing || s.id === String(session.player_id));

  const npcBlocks = npcs.results.map((n) => {
    const mems = memoriesBy.get(n.npc_id) || [];
    const talk = turnsBy.get(n.npc_id) || [];
    const mind = mindOf.get(n.npc_id);
    const beliefs = faithBy.get(n.npc_id) || [];
    const prayed = prayersBy.get(n.npc_id) || [];
    const told = tellingsBy.get(n.npc_id) || [];
    const withWhom = talkWith.get(n.npc_id);
    const holds = heldBy.get(n.npc_id) || [];
    return html`<section class="npc" id="npc-${n.npc_id}">
      <div class="npc-head">
        <h3>${n.name}</h3>
        <span class="tag ${n.kind === 'vampire' ? 'vampire' : 'mortal'}">${n.kind === 'vampire' ? 'vampyr' : 'menneske'}</span>
        <span class="dim">${n.npc_id}</span>
        <span class="dim">· ${mems.length} minne</span>
        ${diedOf.has(n.npc_id) ? html`<span class="tag">død dag ${diedOf.get(n.npc_id).game_day}: ${DEATH_WORDS[diedOf.get(n.npc_id).how] || diedOf.get(n.npc_id).how}</span>${diedOf.get(n.npc_id).forgot === HELD ? html` <span class="tag game">kan vekkjast</span>` : ''}`
    : goneOn.has(n.npc_id) ? html`<span class="tag">død og gravlagd, dag ${goneOn.get(n.npc_id)}</span>` : ''}
      </div>
      ${coreList(n.core)}
      ${mind ? html`<p class="mind"><span class="who">Tenkjer no:</span><span class="tag chat">${mind.mood}</span> <span class="thought">${mind.thought}</span>
        <span class="dim">· dag ${mind.game_day} · ${ago(mind.updated_at)}</span></p>` : ''}
      ${(regardsBy.get(n.npc_id) || []).length > 0 ? html`<p class="mind"><span class="who">Tillit etter samtalar:</span>${(regardsBy.get(n.npc_id) || []).map((r, i) => html`${i ? ' · ' : ''}${/^\d+$/.test(r.about) ? 'spelaren' : r.about} ${r.level}/10`)}</p>` : ''}
      ${beliefs.length > 0 ? html`<p class="mind"><span class="who">Tru:</span>${beliefs.map((f, i) => html`${i ? ' · ' : ''}${f.god} ${f.level}/10`)}</p>` : ''}
      ${holds.length > 0 ? html`<h2>Det ${n.name} har kome til å tru (${holds.length})</h2>
      <table>
        <tr><th>Om</th><th>Humør</th><th>Trua</th><th>Dag</th></tr>
        ${holds.map((b) => html`<tr>
          <td>${b.about === 'self' ? 'seg sjølv' : b.about === 'village' ? 'bygda' : whoIs(b.about)}</td>
          <td>${b.mood || ''}</td>
          <td class="text">${b.belief}</td>
          <td>${b.game_day}</td>
        </tr>`)}
      </table>` : ''}
      ${mems.length === 0 ? html`<p class="dim">Ingen minne enno.</p>` : html`
      <table>
        <tr><th>Viktig</th><th>Om</th><th>Kva</th><th>Humør</th><th>Notat</th><th>Dag</th><th>Kjelde</th></tr>
        ${mems.map((m) => html`<tr>
          <td><span class="beacon" title="${m.importance}/10">${beacon(m.importance)}</span></td>
          <td>${whoIs(m.about)}</td>
          <td>${m.event_type}</td>
          <td>${m.mood || ''}</td>
          <td class="text">${m.note}</td>
          <td>${m.game_day}</td>
          <td><span class="tag ${m.source === 'game' ? 'game' : 'chat'}">${m.source === 'game' ? 'spel' : 'chat'}</span></td>
        </tr>`)}
      </table>`}
      ${prayed.length > 0 ? html`<h2>Bøner (${prayed.length})</h2>
      <table>
        <tr><th>Dag</th><th>Til</th><th>Om</th><th>Orda</th><th>Svar</th><th>Første tanke etter svaret</th></tr>
        ${prayed.map((p) => html`<tr>
          <td>${p.game_day}</td>
          <td>${p.god === 'sky' ? 'Buri (himmelguden)' : p.god}</td>
          <td>${p.kind}</td>
          <td class="text">${p.words}</td>
          <td>${p.answer === null ? html`<span class="tag game">ventar på svar</span>` : html`<span class="tag">${ANSWER_WORDS[p.answer] || p.answer}</span>`}</td>
          <td class="text">${echoOf.get(p.id) || ''}</td>
        </tr>`)}
      </table>` : ''}
      ${told.length > 0 ? html`<h2>Sladder og nytt (${told.length})</h2>
      <table>
        <tr><th>Viktig</th><th>Til</th><th>Om</th><th>Sa</th><th>Fekk til svar</th><th>Dag</th></tr>
        ${told.map((t) => html`<tr>
          <td><span class="beacon" title="${t.importance}/10">${beacon(t.importance)}</span></td>
          <td>til ${whoIs(t.listener)}</td>
          <td>om ${whoIs(t.about)}</td>
          <td class="text">${t.say}</td>
          <td class="text">${t.reply}</td>
          <td>${t.told_on === null ? html`<span class="dim">ikkje sagt enno</span>` : t.told_on}</td>
        </tr>`)}
      </table>` : ''}
      ${talk.length > 0 ? html`<h2>Samtale no (blir sletta når samtalen sluttar)</h2>
      ${withWhom && withWhom !== 'self' ? html`<p class="dim">Snakkar med: ${withWhom}</p>` : ''}
      <ul class="chat">${talk.map((t) => html`<li><span class="who">${t.role === 'player' ? 'Spelar:' : `${n.name}:`}</span>${String(t.text).replace(/<did ([a-z_]+)>$/, ' (spelet såg det skje: $1)')}</li>`)}</ul>` : ''}
    </section>`;
  });

  const body = html`
    <p><a href="/">← Oversikt</a></p>
    <h1>${playerLabel(session.player_id, names)}</h1>
    <p class="dim">${saveOf(session.id, session.player_id) ? `${saveOf(session.id, session.player_id)} · ` : ''}Verd ${session.id} · ${loreOf(session.id) ? 'lore: Himmelgud-soga (eiga verdsbok, aldri blanda med den vanlege)' : 'lore: den vanlege verdsboka'} · starta ${when(session.created_at)} · sist aktiv ${ago(session.last_seen)}${session.ended_at ? raw(` · avslutta ${esc(when(session.ended_at))}`) : ''}</p>
    ${waiting > 0 ? html`<p><span class="tag game">${waiting} ${waiting === 1 ? 'bøn' : 'bøner'} ventar på svar</span> <span class="dim">Ein gud svarar i spelet med tasten I.</span></p>` : ''}
    <h2>Kva bygda meiner</h2>
    <table>
      <tr><th>Om</th><th>Omdøme</th><th>Godhug</th><th>Frykt</th><th>Uvilje</th></tr>
      ${standings.map((s) => html`<tr>
        <td>${whoIs(s.id)}</td>
        <td>${s.standing ? html`<span class="tag game">${STANDING_WORDS[s.standing.word] || s.standing.word}</span>` : html`<span class="dim">ikkje noko snakk enno</span>`}</td>
        <td>${s.standing ? s.standing.love : 0}</td>
        <td>${s.standing ? s.standing.fear : 0}</td>
        <td>${s.standing ? s.standing.hate : 0}</td>
      </tr>`)}
    </table>
    <p class="dim">Rekna frå det bygdefolket hugsar frå dei siste ${REPUTE.days} speldagane og det dei har kome til å tru. Alle i bygda får høyre dette.</p>
    ${gatherings.results.length > 0 ? html`<h2>Samlingar (${gatherings.results.length})</h2>
    <table>
      <tr><th>Dag</th><th>Kva</th><th>Om</th><th>Stode</th><th>Dom</th><th>Til stades</th></tr>
      ${gatherings.results.map((g) => html`<tr>
        <td>${g.game_day}</td>
        <td>${GATHER_WORDS[g.kind] || g.kind}</td>
        <td>${whoIs(g.about)}</td>
        <td>${g.state === 'called' ? html`<span class="tag game">kalla saman</span>` : g.present > 0 ? html`<span class="tag">halden</span>` : html`<span class="dim">ikkje halden</span>`}</td>
        <td>${g.verdict ? html`<span class="tag">${VERDICT_WORDS[g.verdict] || g.verdict}</span>` : ''}</td>
        <td>${g.present}</td>
      </tr>`)}
    </table>` : ''}
    ${accusations.results.length > 0 ? html`<h2>Nattgangaren: skuldingar på tinget (${accusations.results.length})</h2>
    <p class="dim">Spelaren har spurt ut bygda og skulda nokon for å drikke blod om natta. Spelet avgjer dommen frå prova, slekt, vener, uvener og tillit. Bygdefolket får berre vite sanninga når ho viste seg for alle.</p>
    <table>
      <tr><th>Dag</th><th>Skulda</th><th>Prov</th><th>Mot</th><th>For</th><th>Dom</th><th>Var det rett?</th><th>Kva hende så</th></tr>
      ${accusations.results.map((a) => html`<tr>
        <td>${a.game_day}</td>
        <td>${whoIs(a.accused)}</td>
        <td class="text">${proofList(a.proofs).map((p) => html`<div>${p}</div>`)}</td>
        <td>${a.against}</td>
        <td>${a.stood_for}</td>
        <td>${a.verdict ? html`<span class="tag">${VERDICT_WORDS[a.verdict] || a.verdict}</span>` : html`<span class="dim">ikkje dømd</span>`}</td>
        <td>${!a.verdict ? '' : a.truth ? html`<span class="tag vampire">ja, vampyr</span>` : html`<span class="tag mortal">nei, uskuldig</span>`}</td>
        <td>${CASE_ENDINGS[a.ending] || ''}</td>
      </tr>`)}
    </table>` : ''}
    ${voices.length > 0 ? html`<h2>Gudens røyst og draumar (${voices.length})</h2>
    <p class="dim">Ein gud har tala i hovudet på bygdefolk eller kome i ein draum. Orda er det spelaren skreiv, så dei er lagra som chat og forsvinn med chatminna når økta er over. Kvar som høyrde det, tenkjer over det i neste tanke og kan lyde, knele, fortelje det vidare eller be.</p>
    <table>
      <tr><th>Dag</th><th>Kven høyrde</th><th>Gud</th><th>Korleis</th><th>Det dei hugsar</th></tr>
      ${voices.map((m) => html`<tr>
        <td>${m.game_day}</td>
        <td>${whoIs(m.npc_id)}</td>
        <td>${m.about}</td>
        <td><span class="tag">${m.event_type === 'god_dream' ? 'draum' : 'røyst i hovudet'}</span></td>
        <td class="text">${m.note}</td>
      </tr>`)}
    </table>` : ''}
    ${deaths.results.length > 0 ? html`<h2>Dei døde (${deaths.results.length})</h2>
    <table>
      <tr><th>Dag</th><th>Kven</th><th>Korleis</th><th>Av kven</th><th>Alder</th><th>Eigne minne sletta</th><th>Sørgjande som hugsar</th><th>Arv i blodet</th></tr>
      ${deaths.results.map((d) => html`<tr>
        <td>${d.game_day}</td>
        <td>${d.name || whoIs(d.npc_id)} <span class="tag ${d.kind === 'vampire' ? 'vampire' : 'mortal'}">${d.kind === 'vampire' ? 'vampyr' : 'menneske'}</span></td>
        <td>${DEATH_WORDS[d.how] || d.how}${d.thing ? html` <span class="dim">(${d.thing})</span>` : ''}</td>
        <td>${d.killer ? whoIs(d.killer) : html`<span class="dim">ingen, eller ukjent</span>`}</td>
        <td>${d.age === null ? '' : d.age}</td>
        <td>${d.forgot === HELD ? html`<span class="tag game">ikkje enno: ein gud kan vekkje</span>` : d.forgot}</td>
        <td>${d.mourners}</td>
        <td>${d.heirs > 0 ? html`${d.heirs} barn av blodet` : ''}</td>
      </tr>`)}
    </table>
    <p class="dim">Når nokon døyr, held spelet på den døde sine eigne minne i ein time med speling (klokka står når ingen spelar). I den timen kan ein gud vekkje den døde: då lever dei vidare med alt dei hugsa, og dei sjølve, familien og venene får eit minne om at dei kom tilbake. Etter timen blir alt den døde sjølv hugsa og tenkte sletta. Det andre hugsar om den døde blir verande, og familie og vener får eit minne om dødsfallet og årsaka. Ein vampyr sitt barn av blodet arvar nokre få av dei tyngste minna.</p>` : ''}
    ${feuds.length > 0 ? html`<h2>Blodhemn: hat som kan drepe (${feuds.length})</h2>
    <table>
      <tr><th>Kven</th><th>Hatar</th><th>Tyngste urett</th><th>Sum av tunge urettar</th><th>Kva som held handa</th></tr>
      ${feuds.map((f) => html`<tr>
        <td>${whoIs(f.npcId)}</td>
        <td>${whoIs(f.about)}${f.outlaw ? html` <span class="tag">fredlaus</span>` : ''}</td>
        <td>${f.most}</td>
        <td>${f.sum}</td>
        <td>${f.state === 'thing' ? 'ventar på dommen frå tinget' : f.state === 'lull' ? 'det er nett drepe nokon: bygda er på vakt' : html`<span class="tag game">ingenting: kan drepe når dei møtest</span>`}</td>
      </tr>`)}
    </table>
    <p class="dim">Ein bygdebuar kan berre drepe ein annan når eigne minne frå spelet (aldri frå prat) ber ein urett med tyngd ${HATE.one}, til dømes at den andre drap ein av familien, eller tunge urettar (${HATE.heavy} eller meir) som til saman når ${HATE.sum}. AI-en vel sjølv om han går til åtak. Tinget dømmer drapsmannen: bot eller frikjenning kjøler hatet, ein fredlaus kan drepast utan dom. Rekna frå dei ${memories.results.length} nyaste minna i verda.</p>` : ''}
    ${works.length + couples.length + young.length + grownUp.length > 0 ? html`<h2>Bygda byggjer og veks</h2>
    ${works.length > 0 ? html`<h3>Det byggjarane har reist (${works.length})</h3>
    <table>
      <tr><th>Kva</th><th>Namn</th><th>Kvar</th><th>Byrja dag</th><th>Stode</th><th>Held på med</th><th>Rissa inn</th></tr>
      ${works.map((w) => html`<tr>
        <td>${WORK_WORDS[w.kind] || w.kind}${w.god ? html` <span class="dim">til ${GOD_NAMES[w.god] || w.god}</span>` : ''}</td>
        <td>${w.name}</td>
        <td>${w.where}</td>
        <td>${w.begun === null || w.begun === undefined ? '' : w.begun}</td>
        <td>${w.done !== null && w.done !== undefined ? html`<span class="tag">ferdig dag ${w.done}</span>` : html`<span class="tag game">${Number(w.part) || 0} %</span>`}</td>
        <td>${w.done !== null && w.done !== undefined || !w.making ? '' : html`${w.making}<br><span class="dim">${MATERIAL_WORDS[w.need] || w.need || ''}: ${Number(w.have) || 0} av ${Number(w.of) || 0} lass ligg der</span>`}</td>
        <td class="dim">${w.carved || ''}</td>
      </tr>`)}
    </table>` : ''}
    ${couples.length > 0 ? html`<h3>Par (${couples.length})</h3>
    <table>
      <tr><th>Ho</th><th>Han</th><th>Stode</th><th>Sidan dag</th><th>Ventar barn</th></tr>
      ${couples.map((c) => html`<tr>
        <td>${c.woman}</td>
        <td>${c.man}</td>
        <td>${PAIR_WORDS[c.state] || c.state}${c.canon ? html` <span class="dim">(frå før spelet byrja)</span>` : ''}</td>
        <td>${c.since === null || c.since === undefined ? '' : c.since}</td>
        <td>${c.due !== null && c.due !== undefined ? html`<span class="tag game">ventar barn dag ${c.due}</span>` : ''}</td>
      </tr>`)}
    </table>` : ''}
    ${young.length > 0 ? html`<h3>Born (${young.length})</h3>
    <table>
      <tr><th>Namn</th><th>Foreldre</th><th>Fødd dag</th><th>Alder</th><th>Lynne</th><th>Korleis barnet er</th><th>Det barnet seier</th></tr>
      ${young.map((c) => html`<tr>
        <td>${c.name} <span class="dim">(${c.sex === 'f' ? 'jente' : 'gut'})</span></td>
        <td>${c.mother} og ${c.father}</td>
        <td>${c.born === null || c.born === undefined ? '' : c.born}</td>
        <td>${YOUNG_WORDS[c.stage] || c.stage}</td>
        <td>${c.temper}</td>
        <td>${c.nature}${c.ai ? html` <span class="tag">AI-en</span>` : html` <span class="dim">(spelet sitt eige)</span>`}</td>
        <td class="dim">${(Array.isArray(c.sayings) ? c.sayings : []).map((line) => html`«${line}»<br>`)}</td>
      </tr>`)}
    </table>` : ''}
    ${grownUp.length > 0 ? html`<h3>Fødde i bygda og vaksne no (${grownUp.length})</h3>
    <table>
      <tr><th>Namn</th><th>Foreldre</th><th>Fødd dag</th><th>Vaksen dag</th><th>Arbeid</th><th>Lynne</th><th>Kven dei er vortne</th></tr>
      ${grownUp.map((g) => html`<tr>
        <td>${g.name}${g.dead ? html` <span class="tag">død</span>` : ''}</td>
        <td>${g.mother} og ${g.father}</td>
        <td>${g.born === null || g.born === undefined ? '' : g.born}</td>
        <td>${g.grown === null || g.grown === undefined ? '' : g.grown}</td>
        <td>${g.trade}</td>
        <td>${g.temper}</td>
        <td>${g.about}</td>
      </tr>`)}
    </table>` : ''}
    <p class="dim">Spelet avgjer sjølv kvar det kan byggjast, kven som finn saman og når eit barn vert født. AI-en vert spurd om tre ting, som den bygdebuaren det gjeld: kva byggjarane skal reise no, kva barnet skal heite og korleis det er, og kva arbeid den vaksne tek opp.</p>` : ''}
    ${errands.results.length > 0 ? html`<h2>Det samtalane førte til (${errands.results.length})</h2>
    <table>
      <tr><th>Dag</th><th>Kven</th><th>Sa det til</th><th>Kva dei gjekk med på å gjere</th><th>Korleis det gjekk</th></tr>
      ${errands.results.map((e) => html`<tr>
        <td>${e.game_day}</td>
        <td>${whoIs(e.npc_id)}</td>
        <td>${whoIs(e.asker)}</td>
        <td>${errandNn(e.steps, whoIs)}</td>
        <td>${e.state === 'open' ? html`<span class="tag game">held på</span>` : ERRAND_STATE_WORDS[e.state] || e.state}</td>
      </tr>`)}
    </table>
    <p class="dim">Når ein bygdebuar seier i ein samtale at dei skal gjere noko, gjer dei det med ein gong, og hugsar etterpå korleis det gjekk.</p>` : ''}
    ${storyErrands.results.length > 0 ? html`<h2>Ærend AI-en har skrive til historia (${storyErrands.results.length})</h2>
    <table>
      <tr><th>Dag</th><th>Kven bed om det</th><th>Tittel</th><th>Kva det går ut på</th><th>Stega</th><th>Modell</th><th>Kosta</th><th>Korleis det gjekk</th></tr>
      ${storyErrands.results.map((e) => html`<tr>
        <td>${e.game_day}</td>
        <td>${whoIs(e.npc_id)}</td>
        <td>${e.title}</td>
        <td class="text">${e.blurb}</td>
        <td>${storyShapeNn(e.shape)}</td>
        <td>${modelNn(e.model)}</td>
        <td>${dollars(e.micro_usd, 4)}</td>
        <td>${e.end_state === 'ended' ? html`<span class="tag">fullført</span>${errandChoiceNn(e)}` : e.state === 'taken' ? html`<span class="tag">teke inn i spelet</span>` : e.state === 'turned_down' ? html`avvist av spelet <span class="dim">(${e.why})</span>` : html`<span class="tag game">skrive, ventar på spelet</span>`}</td>
      </tr>`)}
    </table>
    <p class="dim">Ein bygdebuar finn på eit lite ærend til spelaren, av det dei hugsar og det som skjer i bygda. Spelet tek det berre inn når kvar stad og kvart namn finst.</p>` : ''}
    ${pages.results.length > 0 ? html`<h2>Verdsboka: det forteljarane har skrive (${pages.results.length})</h2>
    <table>
      <tr><th>Dag</th><th>Skrive av</th><th>Del</th><th>Tittel</th><th>Sida</th></tr>
      ${pages.results.map((p) => html`<tr>
        <td>${p.game_day}</td>
        <td>${whoIs(p.npc_id)} <span class="dim">(${KEEPER_WORDS[p.keeper] || p.keeper})</span></td>
        <td>${p.part === 'future' ? 'framtid' : 'notid'}</td>
        <td>${p.title}</td>
        <td class="text page">${p.text}</td>
      </tr>`)}
    </table>` : ''}
    ${evenings.results.length > 0 ? html`<h2>Kveldane ved elden: det skalden har fortalt (${evenings.results.length})</h2>
    <table>
      <tr><th>Dag</th><th>Fortald av</th><th>Kva slag</th><th>Tittel</th><th>Det som vart sagt</th><th>Høyrde på</th></tr>
      ${evenings.results.map((e) => html`<tr>
        <td>${e.game_day}</td>
        <td>${whoIs(e.npc_id)}</td>
        <td>${EVENING_WORDS[e.form] || e.form}${e.about ? html` <span class="dim">(om ${whoIs(e.about)})</span>` : ''}</td>
        <td>${e.title}</td>
        <td class="text page">${eveningText(e, whoIs)}</td>
        <td>${e.heard > 0 ? e.heard : html`<span class="dim">vart ikkje halden</span>`}</td>
      </tr>`)}
    </table>` : ''}
    ${stones.results.length > 0 ? html`<h2>Runesteinane over dei døde (${stones.results.length})</h2>
    <table>
      <tr><th>Reist dag</th><th>Over</th><th>Det som står på steinen</th></tr>
      ${stones.results.map((s) => html`<tr>
        <td>${s.game_day}</td>
        <td>${s.name}</td>
        <td class="text">${s.line} ${s.words}</td>
      </tr>`)}
    </table>` : ''}
    ${sagas.results.length > 0 ? html`<h2>Soga til slutt: heile soga fortald til spelaren (${sagas.results.length})</h2>
    ${sagas.results.map((s) => html`<h3>${s.title} <span class="dim">(dag ${s.game_day}${s.teller ? html`, fortald av ${s.teller}` : ''})</span></h3>
    <table>
      <tr><th>Korleis det byrja</th><td class="text page">${s.origin}</td></tr>
      <tr><th>Dagane i dalen</th><td class="text page">${s.days}</td></tr>
      <tr><th>Kva det vart til</th><td class="text page">${s.ending}</td></tr>
    </table>`)}` : ''}
    ${happenings.results.length > 0 ? html`<h2>Det som har hendt i verda (${happenings.results.length})</h2>
    <table>
      <tr><th>Viktig</th><th>Dag</th><th>Kva</th><th>Overskrift</th><th>Det folk har høyrt</th><th>Stad</th></tr>
      ${happenings.results.map((h) => html`<tr>
        <td><span class="beacon" title="${h.weight}/10">${beacon(h.weight)}</span></td>
        <td>${h.game_day}</td>
        <td>${h.kind}${h.far ? html` <span class="dim">(langvegs frå)</span>` : ''}</td>
        <td>${h.title}</td>
        <td class="text">${h.text}</td>
        <td>${h.place}</td>
      </tr>`)}
    </table>` : ''}
    <h2>NPC-ar og minna deira (${npcs.results.length})</h2>
    ${npcBlocks.length === 0 ? html`<p class="dim">Ingen NPC-ar i denne verda enno.</p>` : npcBlocks}
    <h2>Tryggleiks-hendingar for denne spelaren</h2>
    ${securityTable(security.results, names)}`;
  return page(names.get(String(session.player_id)) || `Spelar ${session.player_id}`, body);
}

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

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const KIND = /^[a-z_]{1,40}$/;
const ROBLOX_ID = /^\d{1,19}$/;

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

async function overview(env) {
  const now = Date.now();
  const today = todayUtc();
  const [globalRow, activeRow, sessionRows, memoryRow, securityCount, recentSecurity] = await Promise.all([
    env.DB.prepare("SELECT day, count FROM rate_limits WHERE key = 'global'").first(),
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
  ]);

  const sessions = sessionRows.results;
  const names = await robloxNames(sessions.map((s) => s.player_id));
  const calls = globalRow && globalRow.day === today ? globalRow.count : 0;
  const cap = Number(env.GLOBAL_DAILY) > 0 ? Number(env.GLOBAL_DAILY) : 20000;
  const percent = Math.min(100, Math.round((calls / cap) * 100));

  const body = html`
    <h1>Oversikt</h1>
    <div class="cards">
      <div class="card"><div class="num">${calls}</div><div class="label">Claude-kall i dag av ${cap} (${percent} %)</div>
        <div class="bar"><span class="w${Math.round(percent / 5) * 5}"></span></div></div>
      <div class="card"><div class="num">${activeRow ? activeRow.n : 0}</div><div class="label">Spelarar som har prata i dag</div></div>
      <div class="card"><div class="num">${sessions.length}</div><div class="label">Spelar-verder (sessions)</div></div>
      <div class="card"><div class="num">${memoryRow ? memoryRow.n : 0}</div><div class="label">Minne lagra hos NPC-ar</div></div>
      <div class="card"><div class="num">${securityCount ? securityCount.n : 0}</div><div class="label">Tryggleiks-hendingar siste 24 t</div></div>
    </div>

    <h2>Spelarar</h2>
    ${sessions.length === 0 ? html`<p class="dim">Ingen spelarar enno.</p>` : html`
    <table>
      <tr><th>Spelar</th><th>Sist aktiv</th><th>NPC-ar</th><th>Minne</th><th>Starta</th><th>Status</th></tr>
      ${sessions.map((s) => html`<tr>
        <td><a href="/s/${encodeURIComponent(s.id)}">${playerLabel(s.player_id, names)}</a></td>
        <td>${ago(s.last_seen, now)}</td>
        <td>${s.npc_count}</td>
        <td>${s.memory_count}</td>
        <td class="dim">${when(s.created_at)}</td>
        <td>${s.ended_at ? html`<span class="tag">avslutta</span>` : html`<span class="tag game">open</span>`}</td>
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

async function sessionPage(env, sessionId) {
  const session = await env.DB.prepare('SELECT id, player_id, created_at, last_seen, ended_at FROM sessions WHERE id = ?').bind(sessionId).first();
  if (!session) return page('Ikkje funne', html`<h1>Fann ikkje denne spelar-verda</h1><p><a href="/">Tilbake</a></p>`, { status: 404 });

  const [npcs, memories, turns, security] = await Promise.all([
    env.DB.prepare('SELECT npc_id, name, kind, core, created_at FROM npcs WHERE session_id = ? ORDER BY name').bind(sessionId).all(),
    env.DB.prepare(
      `SELECT id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at FROM memories
       WHERE session_id = ? ORDER BY id DESC LIMIT 2000`,
    ).bind(sessionId).all(),
    env.DB.prepare('SELECT npc_id, role, text, created_at FROM turns WHERE session_id = ? ORDER BY id LIMIT 500').bind(sessionId).all(),
    env.DB.prepare('SELECT at, kind, detail, session_id, player_id FROM security_log WHERE session_id = ? ORDER BY id DESC LIMIT 50').bind(sessionId).all(),
  ]);
  const names = await robloxNames([session.player_id]);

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

  const npcBlocks = npcs.results.map((n) => {
    const mems = memoriesBy.get(n.npc_id) || [];
    const talk = turnsBy.get(n.npc_id) || [];
    return html`<section class="npc" id="npc-${n.npc_id}">
      <div class="npc-head">
        <h3>${n.name}</h3>
        <span class="tag ${n.kind === 'vampire' ? 'vampire' : 'mortal'}">${n.kind === 'vampire' ? 'vampyr' : 'menneske'}</span>
        <span class="dim">${n.npc_id}</span>
        <span class="dim">· ${mems.length} minne</span>
      </div>
      ${coreList(n.core)}
      ${mems.length === 0 ? html`<p class="dim">Ingen minne enno.</p>` : html`
      <table>
        <tr><th>Viktig</th><th>Om</th><th>Kva</th><th>Humør</th><th>Notat</th><th>Dag</th><th>Kjelde</th></tr>
        ${mems.map((m) => html`<tr>
          <td><span class="beacon" title="${m.importance}/10">${beacon(m.importance)}</span></td>
          <td>${m.about}</td>
          <td>${m.event_type}</td>
          <td>${m.mood || ''}</td>
          <td class="text">${m.note}</td>
          <td>${m.game_day}</td>
          <td><span class="tag ${m.source === 'game' ? 'game' : 'chat'}">${m.source === 'game' ? 'spel' : 'chat'}</span></td>
        </tr>`)}
      </table>`}
      ${talk.length > 0 ? html`<h2>Samtale no (blir sletta når samtalen sluttar)</h2>
      <ul class="chat">${talk.map((t) => html`<li><span class="who">${t.role === 'player' ? 'Spelar:' : `${n.name}:`}</span>${t.text}</li>`)}</ul>` : ''}
    </section>`;
  });

  const body = html`
    <p><a href="/">← Oversikt</a></p>
    <h1>${playerLabel(session.player_id, names)}</h1>
    <p class="dim">Verd ${session.id} · starta ${when(session.created_at)} · sist aktiv ${ago(session.last_seen)}${session.ended_at ? raw(` · avslutta ${esc(when(session.ended_at))}`) : ''}</p>
    <h2>NPC-ar og minna deira (${npcs.results.length})</h2>
    ${npcBlocks.length === 0 ? html`<p class="dim">Ingen NPC-ar i denne verda enno.</p>` : npcBlocks}
    <h2>Tryggleiks-hendingar for denne spelaren</h2>
    ${securityTable(security.results, names)}`;
  return page(names.get(String(session.player_id)) || `Spelar ${session.player_id}`, body);
}

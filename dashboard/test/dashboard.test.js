// End-to-end tests: the real Worker, a real local database with the backend's
// own schema, and a fake Roblox name service.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const PASSWORD = 'correct-horse-battery-staple-123';
const BASE = 'https://dash.test';
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const EVIL = '<script>alert(1)</script><img src=x onerror=alert(2)>';

let mf;
let db;
let robloxCalls = 0;

function fakeOutbound(request) {
  robloxCalls += 1;
  if (new URL(request.url).hostname !== 'users.roblox.com') return new Response('no', { status: 500 });
  return Response.json({ data: [{ id: 1234567890, name: 'Martin', displayName: '<b>Evil</b>' }] });
}

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: [
      { type: 'ESModule', path: SRC + 'index.js' },
      { type: 'ESModule', path: SRC + 'auth.js' },
      { type: 'ESModule', path: SRC + 'html.js' },
    ],
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'test-db' },
    bindings: { DASHBOARD_PASSWORD: PASSWORD, GLOBAL_DAILY: '20000' },
    outboundService: fakeOutbound,
  }));
  db = await mf.getD1Database('DB');
  const schema = readFileSync(new URL('./backend-schema.sql', import.meta.url), 'utf8');
  const statements = schema.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  for (const sql of statements) await db.prepare(sql).run();

  const now = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  await db.batch([
    db.prepare('INSERT INTO sessions (id, player_id, created_at, last_seen) VALUES (?, ?, ?, ?)').bind('s_1234567890', '1234567890', now - 5000, now - 1000),
    db.prepare('INSERT INTO npcs (session_id, npc_id, name, kind, core, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind('s_1234567890', 'villager_Lucia', `Lucia ${EVIL}`, 'mortal', JSON.stringify({ job: 'baker', secret: EVIL }), now),
    db.prepare(`INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind('s_1234567890', 'villager_Lucia', 'chat', 'player', 'threat', 'afraid', 7, `note ${EVIL}`, 3, now),
    db.prepare('INSERT INTO turns (session_id, npc_id, role, text, created_at) VALUES (?, ?, ?, ?, ?)').bind('s_1234567890', 'villager_Lucia', 'player', `hi ${EVIL}`, now),
    db.prepare('INSERT INTO rate_limits (key, last_at, day, count) VALUES (?, ?, ?, ?)').bind('global', now, today, 4321),
    db.prepare('INSERT INTO rate_limits (key, last_at, day, count) VALUES (?, ?, ?, ?)').bind('p:1234567890', now, today, 12),
    db.prepare('INSERT INTO security_log (at, kind, detail, session_id, player_id) VALUES (?, ?, ?, ?, ?)').bind(now, 'safety_break', `npc ${EVIL}`, 's_1234567890', '1234567890'),
    db.prepare('INSERT INTO security_log (at, kind, detail, session_id, player_id) VALUES (?, ?, ?, ?, ?)').bind(now, 'rate_limited', 'daily', null, null),
  ]);
});

after(async () => { if (mf) await mf.dispose(); });

const get = (path, headers = {}) => mf.dispatchFetch(BASE + path, { headers, redirect: 'manual' });
const login = (password, headers = { origin: BASE }) => mf.dispatchFetch(BASE + '/login', {
  method: 'POST', redirect: 'manual',
  headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
  body: new URLSearchParams({ password }).toString(),
});

async function cookie() {
  const res = await login(PASSWORD);
  assert.equal(res.status, 303);
  return res.headers.get('set-cookie').split(';')[0];
}

test('every page except login and css sends strangers to the login page', async () => {
  for (const path of ['/', '/security', '/s/s_1234567890', '/nope']) {
    const res = await get(path);
    assert.equal(res.status, 303, path);
    assert.equal(res.headers.get('location'), '/login');
  }
  assert.equal((await get('/login')).status, 200);
  assert.equal((await get('/style.css')).status, 200);
});

test('wrong password is refused and gives no cookie', async () => {
  const res = await login('wrong-password-wrong-password');
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.match(await res.text(), /Feil passord/);
  const empty = await login('');
  assert.equal(empty.status, 401);
});

test('right password gives a locked-down cookie', async () => {
  const res = await login(PASSWORD);
  assert.equal(res.status, 303);
  const setCookie = res.headers.get('set-cookie');
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(setCookie.includes(flag), flag);
  assert.ok(setCookie.startsWith('__Host-npcdash=v1.'));
});

test('login from another website is blocked', async () => {
  assert.equal((await login(PASSWORD, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await login(PASSWORD, { origin: 'null', 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await login(PASSWORD, { origin: BASE, 'sec-fetch-site': 'same-site' })).status, 403);
});

test('login from the real login page works the way Chrome sends it', async () => {
  // Chrome sends Origin: null for a form post when the referrer policy is strict.
  const res = await login(PASSWORD, { origin: 'null', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' });
  assert.equal(res.status, 303);
  assert.ok(res.headers.get('set-cookie'));
  const plain = await login(PASSWORD, { origin: BASE, 'sec-fetch-site': 'same-origin' });
  assert.equal(plain.status, 303);
});

test('forged, tampered or expired cookies do not work', async () => {
  const good = await cookie();
  const value = good.split('=')[1];
  const [v, expires, sig] = value.split('.');
  const variants = [
    `__Host-npcdash=v1.${Number(expires) + 999}.${sig}`,           // longer life, same signature
    `__Host-npcdash=${v}.${expires}.${'0'.repeat(64)}`,           // made-up signature
    `__Host-npcdash=v1.1000.${sig}`,                                // long expired
    '__Host-npcdash=admin',
  ];
  for (const c of variants) assert.equal((await get('/', { cookie: c })).status, 303, c);
  assert.equal((await get('/', { cookie: good })).status, 200);
});

test('overview shows usage, players and security events', async () => {
  const res = await get('/', { cookie: await cookie() });
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.match(body, /4321/);
  assert.match(body, /Claude-kall i dag/);
  assert.match(body, /\/s\/s_1234567890/);
  assert.match(body, /safety_break/);
  assert.match(body, /@Martin/);
});

test('all game and Roblox text is shown as plain text, never as HTML', async () => {
  const c = await cookie();
  for (const path of ['/', '/security', '/s/s_1234567890']) {
    const res = await get(path, { cookie: c });
    const body = await res.text();
    assert.ok(!body.includes('<script>alert'), path);
    assert.ok(!body.includes('<img src=x'), path);
    assert.ok(!body.includes('<b>Evil</b>'), path);
    assert.ok(!/<script/i.test(body), path);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.ok(!/script-src/.test(csp));
  }
  const session = await (await get('/s/s_1234567890', { cookie: c })).text();
  assert.ok(session.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(session.includes('&lt;b&gt;Evil&lt;/b&gt;'));
});

test('session page shows NPCs, core, memory beacons and the current talk', async () => {
  const body = await (await get('/s/s_1234567890', { cookie: await cookie() })).text();
  assert.match(body, /villager_Lucia/);
  assert.match(body, /baker/);
  assert.match(body, /●●●●●●●○○○/);
  assert.match(body, /threat/);
  assert.match(body, /Samtale no/);
});

test('bad or unknown session ids give 404, not an error', async () => {
  const c = await cookie();
  assert.equal((await get('/s/nobody', { cookie: c })).status, 404);
  assert.equal((await get("/s/x'%20OR%201=1--", { cookie: c })).status, 404);
  assert.equal((await get('/s/%E0%A4%A', { cookie: c })).status, 404);
});

test('security page filters by kind and ignores junk filters', async () => {
  const c = await cookie();
  const filtered = await (await get('/security?kind=rate_limited', { cookie: c })).text();
  assert.match(filtered, /daily/);
  assert.ok(!filtered.includes('<td><span class="tag bad">safety_break'));
  const junk = await get("/security?kind=x'%3B DROP TABLE", { cookie: c });
  assert.equal(junk.status, 200);
});

test('the dashboard never changes the database', async () => {
  const c = await cookie();
  const before = await db.prepare('SELECT (SELECT COUNT(*) FROM sessions) a, (SELECT COUNT(*) FROM memories) b, (SELECT COUNT(*) FROM security_log) c, (SELECT COUNT(*) FROM turns) d').first();
  for (const path of ['/', '/security', '/s/s_1234567890']) await get(path, { cookie: c });
  await login('wrong-password-wrong-password');
  const after = await db.prepare('SELECT (SELECT COUNT(*) FROM sessions) a, (SELECT COUNT(*) FROM memories) b, (SELECT COUNT(*) FROM security_log) c, (SELECT COUNT(*) FROM turns) d').first();
  assert.deepEqual(after, before);
});

test('logout clears the cookie; POST to pages is refused', async () => {
  const c = await cookie();
  const out = await mf.dispatchFetch(BASE + '/logout', { method: 'POST', redirect: 'manual', headers: { cookie: c, origin: BASE } });
  assert.equal(out.status, 303);
  assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  const post = await mf.dispatchFetch(BASE + '/', { method: 'POST', redirect: 'manual', headers: { cookie: c, origin: BASE } });
  assert.equal(post.status, 405);
});

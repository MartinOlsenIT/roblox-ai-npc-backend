// End-to-end tests: the real Worker, a real local database with the backend's
// own schema, and a fake Roblox name service.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { standingOf } from '../src/repute.js';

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
      { type: 'ESModule', path: SRC + 'repute.js' },
      { type: 'ESModule', path: SRC + 'feuds.js' },
    ],
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'test-db' },
    bindings: { DASHBOARD_PASSWORD: PASSWORD, GLOBAL_DAILY: '20000', MONTHLY_BUDGET_USD: '200' },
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
    // What the villagers do by themselves: a thought, faith, prayers, gossip and what it cost.
    db.prepare('INSERT INTO npcs (session_id, npc_id, name, kind, core, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind('s_1234567890', 'villager_Aud', 'Aud', 'mortal', '{}', now),
    db.prepare('INSERT INTO rate_limits (key, last_at, day, count) VALUES (?, ?, ?, ?)').bind('think_global', now, today, 777),
    db.prepare('INSERT INTO minds (session_id, npc_id, mood, thought, game_day, updated_at) VALUES (?, ?, ?, ?, ?, ?)').bind('s_1234567890', 'villager_Lucia', 'uneasy', `The bread burnt ${EVIL}`, 3, now - 60000),
    db.prepare('INSERT INTO faith (session_id, npc_id, god, level) VALUES (?, ?, ?, ?)').bind('s_1234567890', 'villager_Lucia', 'thor', 8),
    db.prepare('INSERT INTO faith (session_id, npc_id, god, level) VALUES (?, ?, ?, ?)').bind('s_1234567890', 'villager_Lucia', 'white_christ', 2),
    db.prepare('INSERT INTO prayers (session_id, npc_id, god, kind, words, game_day, created_at, answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind('s_1234567890', 'villager_Lucia', 'thor', 'protection', `Thor, keep the dead away ${EVIL}`, 3, now, null),
    db.prepare('INSERT INTO prayers (session_id, npc_id, god, kind, words, game_day, created_at, answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind('s_1234567890', 'villager_Lucia', 'freyja', 'love', 'Freyja, let him look my way.', 2, now, 'granted'),
    db.prepare('INSERT INTO tellings (session_id, speaker, listener, about, note, say, reply, importance, created_at, told_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind('s_1234567890', 'villager_Lucia', 'villager_Aud', '1234567890', 'note', `I saw blood on the newcomer ${EVIL}`, 'Hush!', 6, now, 3),
    db.prepare('INSERT INTO tellings (session_id, speaker, listener, about, note, say, reply, importance, created_at, told_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind('s_1234567890', 'villager_Lucia', 'villager_Aud', 'villager_Aud', 'note', 'Your loom is the best here.', '', 2, now, null),
    db.prepare('INSERT INTO talks (session_id, npc_id, speaker) VALUES (?, ?, ?)').bind('s_1234567890', 'villager_Lucia', 'odin'),
    db.prepare('INSERT INTO spend (day, purpose, calls, micro_usd) VALUES (?, ?, ?, ?)').bind(today, 'think', 5000, 1150000),
    db.prepare('INSERT INTO spend (day, purpose, calls, micro_usd) VALUES (?, ?, ?, ?)').bind(today, 'talk', 400, 80000),
    db.prepare('INSERT INTO spend (day, purpose, calls, micro_usd) VALUES (?, ?, ?, ?)').bind(`${today.slice(0, 8)}01`, 'memory', 100, 20000),
    db.prepare('INSERT INTO spend (day, purpose, calls, micro_usd) VALUES (?, ?, ?, ?)').bind('2020-01-01', 'think', 9, 99000000),
    db.prepare('INSERT INTO spend (day, purpose, calls, micro_usd) VALUES (?, ?, ?, ?)').bind(today, 'night', 31, 900),
    db.prepare('INSERT INTO spend (day, purpose, calls, micro_usd) VALUES (?, ?, ?, ?)').bind(today, 'errand', 47, 900),
    db.prepare('INSERT INTO spend (day, purpose, calls, micro_usd) VALUES (?, ?, ?, ?)').bind(today, 'evening', 53, 900),
    db.prepare(`INSERT INTO evenings (session_id, game_day, npc_id, form, title, lines, calls, about, heard, created_at)
      VALUES ('s_1234567890', 9, 'villager_Aud', 'deed', 'The Hand <script>alert(1)</script>', ?, ?, '1234567890', 6, ?)`)
      .bind(JSON.stringify(['Hear me!', 'One came over the hill.']), JSON.stringify([{ who: 'villager_Lucia', after: 1, say: 'Louder! <script>' }]), now),
    db.prepare(`INSERT INTO evenings (session_id, game_day, npc_id, created_at) VALUES ('s_1234567890', 10, 'villager_Aud', ?)`).bind(now),
    db.prepare(`INSERT INTO stones (session_id, npc_id, name, line, words, game_day, created_at)
      VALUES ('s_1234567890', 'villager_Tor', 'Tor', 'Aud raised this stone after Tor, a good son.', 'No sea feared <script>him.', 9, ?)`).bind(now),
    db.prepare('INSERT INTO db_use (day, kind, requests, rows_read, rows_written) VALUES (?, ?, ?, ?, ?)').bind(today, 'think', 1200, 336000, 12000),
    db.prepare('INSERT INTO db_use (day, kind, requests, rows_read, rows_written) VALUES (?, ?, ?, ?, ?)').bind(today, 'other', 300, 9000, 500),
    db.prepare('INSERT INTO db_use (day, kind, requests, rows_read, rows_written) VALUES (?, ?, ?, ?, ?)').bind('2020-01-01', 'think', 10, 99999999, 5),
  ]);
  // Lasting beliefs, what the village makes of the player, gatherings, the buried and the world's own memory.
  const saw = (npc, mood, importance) => db.prepare(`INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
    VALUES ('s_1234567890', ?, 'game', '1234567890', 'saw_deed', ?, ?, 'I saw it myself.', 3, ?)`).bind(npc, mood, importance, now);
  await db.batch([
    saw('villager_Lucia', 'angry', 7),
    saw('villager_Aud', 'angry', 8),
    db.prepare('INSERT INTO beliefs (session_id, npc_id, about, belief, mood, game_day, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind('s_1234567890', 'villager_Lucia', '1234567890', `The newcomer struck Aud, and I will not forget it ${EVIL}`, 'angry', 3, now),
    db.prepare('INSERT INTO beliefs (session_id, npc_id, about, belief, mood, game_day, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind('s_1234567890', 'villager_Lucia', 'self', 'I am braver than I thought.', 'happy', 3, now),
    db.prepare("INSERT INTO gatherings (session_id, kind, about, game_day, state, verdict, present, created_at) VALUES ('s_1234567890', 'thing', '1234567890', 3, 'over', 'outlawed', 4, ?)").bind(now),
    db.prepare("INSERT INTO accusations (session_id, gathering_id, accused, accuser, proofs, verdict, truth, ending, against, stood_for, game_day, created_at) VALUES ('s_1234567890', 1, 'villager_Aud', '1234567890', '[\"Somebody <b>tall</b> walked north.\"]', 'outlawed', 1, 'banished', 7, 2, 3, ?)").bind(now),
    db.prepare("INSERT INTO gatherings (session_id, kind, about, game_day, state, verdict, present, created_at) VALUES ('s_1234567890', 'burial', 'villager_Aud', 3, 'called', '', 0, ?)").bind(now),
    // What the village has built and who was born in it (the backend's village.js).
    db.prepare("INSERT INTO village (session_id, part, game_day, state, updated_at) VALUES ('s_1234567890', 'works', 9, ?, ?)").bind(JSON.stringify({ day: 9, works: [
      { kind: 'shrine', god: 'thor', name: `Thor's Stone ${EVIL}`, carved: 'Here he stood.', where: 'east of the village', begun: 4, done: 6, part: 100, making: '', need: null, have: 0, of: 0 },
      { kind: 'house', god: null, name: "Signe and Trygve's house", carved: '', where: 'by the west gate', begun: 7, done: null, part: 40, making: 'the walls', need: 'timber', have: 2, of: 5 },
    ] }), now),
    db.prepare("INSERT INTO village (session_id, part, game_day, state, updated_at) VALUES ('s_1234567890', 'kin', 9, ?, ?)").bind(JSON.stringify({ day: 9,
      pairs: [{ woman: 'Signe', man: 'Trygve', state: 'wed', since: 5, due: 10, canon: false }],
      young: [{ name: 'Dagny', sex: 'f', mother: 'Signe', father: 'Trygve', born: 6, stage: 'child', temper: 'cheerful despite the dark', nature: `Laughs a lot ${EVIL}`, sayings: ['I can whistle.'], ai: true }] }), now),
    db.prepare("INSERT INTO village (session_id, part, game_day, state, updated_at) VALUES ('s_1234567890', 'grown', 9, 'not json', ?)").bind(now),
    db.prepare("INSERT INTO gone (session_id, npc_id, game_day, created_at) VALUES ('s_1234567890', 'villager_Aud', 3, ?)").bind(now),
    // How two of them died (the backend's deaths.js). One was buried before the game said how.
    db.prepare("INSERT INTO npcs (session_id, npc_id, name, kind, core, created_at) VALUES ('s_1234567890', 'villager_Tomas', 'Old Tomas', 'mortal', '{}', ?)").bind(now),
    db.prepare("INSERT INTO gone (session_id, npc_id, game_day, created_at) VALUES ('s_1234567890', 'villager_Tomas', 8, ?)").bind(now),
    db.prepare(`INSERT INTO deaths (session_id, npc_id, name, game_day, how, killer, thing, age, kind, forgot, mourners, heirs, created_at)
      VALUES ('s_1234567890', 'villager_Tomas', ?, 8, 'killed', '1234567890', ?, 74, 'mortal', 212, 3, 0, ?)`).bind(`Old Tomas ${EVIL}`, `axe ${EVIL}`, now),
    db.prepare(`INSERT INTO deaths (session_id, npc_id, name, game_day, how, killer, thing, age, kind, forgot, mourners, heirs, created_at)
      VALUES ('s_1234567890', 'kindred_Varney', 'Varney', 9, 'sun', '', '', NULL, 'vampire', 40, 1, 1, ?)`).bind(now),
    // (a death the game still holds: a god may call this one back, so nothing of hers is deleted yet)
    db.prepare(`INSERT INTO deaths (session_id, npc_id, name, game_day, how, killer, thing, age, kind, forgot, mourners, heirs, created_at)
      VALUES ('s_1234567890', 'villager_Signe', 'Signe', 9, 'god', 'thor', '', 31, 'mortal', -1, 2, 0, ?)`).bind(now),
    db.prepare("INSERT INTO happenings (session_id, kind, title, text, place, weight, far, game_day, created_at) VALUES ('s_1234567890', 'death', 'Aud is buried', ?, 'the_square', 5, 0, 3, ?)")
      .bind(`Aud was laid in the ground ${EVIL}`, now),
    db.prepare("INSERT INTO pages (session_id, npc_id, keeper, part, title, text, game_day, created_at) VALUES ('s_1234567890', 'villager_Aud', 'skald', 'present', 'The Stranger at the Well', ?, 3, ?)")
      .bind(`Blood on the well-stones,\nthe stranger struck. ${EVIL}`, now),
    db.prepare("INSERT INTO pages (session_id, npc_id, keeper, part, title, text, game_day, created_at) VALUES ('s_1234567890', 'villager_Lucia', 'seer', 'future', '', '', 4, ?)").bind(now),
    db.prepare('INSERT INTO spend (day, purpose, calls, micro_usd) VALUES (?, ?, ?, ?)').bind(today, 'book', 23, 700),
    db.prepare("INSERT INTO sagas (session_id, npc_id, teller, title, origin, days, ending, game_day, created_at) VALUES ('s_1234567890', 'villager_Aud', 'Aud', 'The Saga of the Shut Door', ?, 'You kept the door shut.', 'A red moon is foretold.', 6, ?)")
      .bind(`You came over the fell. ${EVIL}`, now),
    db.prepare("INSERT INTO errands (session_id, npc_id, asker, steps, state, game_day, created_at) VALUES ('s_1234567890', 'villager_Aud', '1234567890', ?, 'stood_up', 3, ?)").bind(JSON.stringify([{ do: 'talk_to', at: null, with: 'villager_Lucia' }, { do: 'wait', at: 'the_boathouse', with: '1234567890' }]), now),
    db.prepare("INSERT INTO errands (session_id, npc_id, asker, steps, state, game_day, created_at) VALUES ('s_1234567890', 'villager_Aud', 'thor', '<script>', 'open', 4, ?)").bind(now),
    db.prepare("INSERT INTO sagas (session_id, game_day, created_at) VALUES ('s_1234567890', 7, ?)").bind(now),
    db.prepare("INSERT INTO story_errands (session_id, npc_id, game_day, title, blurb, shape, model, state, why, micro_usd, created_at) VALUES ('s_1234567890', 'villager_Aud', 4, 'The tongs <script>', 'Aud asks you to find them.', 'look,talk,choice', 'claude-haiku-5-5', 'taken', '', 700, ?)").bind(now),
    db.prepare(`INSERT INTO story_errand_ends (errand_id, session_id, parts, state, option, ended_at) SELECT id, session_id, '{"options":["Tell <him>","Say nothing"],"parts":[]}', 'ended', 1, ? FROM story_errands WHERE state = 'taken'`).bind(now),
    db.prepare("INSERT INTO story_errands (session_id, npc_id, game_day, title, blurb, shape, model, state, why, micro_usd, created_at) VALUES ('s_1234567890', 'villager_Aud', 5, 'A watch', 'Aud asks you to watch.', 'watch', 'claude-opus-5-6', 'turned_down', 'step 1: no such place: <script>', 28000, ?)").bind(now),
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

test('each of a player\'s saves is a world of its own on the overview, with its number', async () => {
  const { saveOf } = await import('../src/index.js');
  assert.equal(saveOf('s_1234567890', '1234567890'), 'Save 1');
  assert.equal(saveOf('s_1234567890_3', '1234567890'), 'Save 3');
  assert.equal(saveOf('s_1234567890_0', '1234567890'), 'Utan save (naudverd)');
  assert.equal(saveOf('s_12345678901', '1234567890'), '');
  assert.equal(saveOf('s_test', 'test2'), '');
  // A True Sky God save: the same save number, and the lore read from the ending, as the backend reads it.
  const { loreOf } = await import('../src/index.js');
  const backend = await import('../../src/lore.js');
  assert.equal(saveOf('s_1234567890_3_sky', '1234567890'), 'Save 3');
  assert.equal(saveOf('s_1234567890_0_sky', '1234567890'), 'Utan save (naudverd)');
  for (const id of ['s_1234567890', 's_1234567890_3', 's_1234567890_3_sky', 's_1234567890_0_sky', 'test_1234567890_2_sky', 's_sky', 'sky', 's_1_skye']) {
    assert.equal(loreOf(id), backend.loreOf(id), id);
  }
  assert.equal(loreOf('s_1234567890_3_sky'), 'sky');
  assert.equal(loreOf('s_1234567890_3'), '');
  assert.equal(saveOf(`s_1234567890_${EVIL}`, '1234567890'), '');

  const now = Date.now();
  await db.prepare('INSERT INTO sessions (id, player_id, created_at, last_seen) VALUES (?, ?, ?, ?)').bind('s_1234567890_2', '1234567890', now - 4000, now - 500).run();
  const body = await (await get('/', { cookie: await cookie() })).text();
  assert.match(body, /<th>Save<\/th>/);
  assert.match(body, /\/s\/s_1234567890_2"[\s\S]*?<td>Save 2<\/td>/);
  assert.match(body, /\/s\/s_1234567890"[\s\S]*?<td>Save 1<\/td>/);
  const one = await (await get('/s/s_1234567890_2', { cookie: await cookie() })).text();
  assert.match(one, /Save 2 · Verd s_1234567890_2 · lore: den vanlege verdsboka/);
  // A True Sky God save says so, on the overview and on its own page.
  await db.prepare('INSERT INTO sessions (id, player_id, created_at, last_seen) VALUES (?, ?, ?, ?)').bind('s_1234567890_3_sky', '1234567890', now - 3000, now - 400).run();
  const withSky = await (await get('/', { cookie: await cookie() })).text();
  assert.match(withSky, /\/s\/s_1234567890_3_sky"[\s\S]*?<td>Save 3 <span class="tag">Himmelgud-soga<\/span><\/td>/);
  assert.doesNotMatch(withSky.split('/s/s_1234567890_2"')[1].split('</tr>')[0], /Himmelgud/);
  const skyPage = await (await get('/s/s_1234567890_3_sky', { cookie: await cookie() })).text();
  assert.match(skyPage, /Save 3 · Verd s_1234567890_3_sky · lore: Himmelgud-soga/);
  // A prayer to the sky god there is shown by his name, not by his key.
  await db.prepare('INSERT INTO npcs (session_id, npc_id, name, kind, core, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind('s_1234567890_3_sky', 'villager_Ketil', 'Ketil', 'mortal', '{}', now).run();
  await db.prepare('INSERT INTO prayers (session_id, npc_id, god, kind, words, game_day, created_at, answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind('s_1234567890_3_sky', 'villager_Ketil', 'sky', 'protection', 'Keep my boat.', 4, now, null).run();
  const skyPrayers = await (await get('/s/s_1234567890_3_sky', { cookie: await cookie() })).text();
  assert.match(skyPrayers, /<td>Buri \(himmelguden\)<\/td>\s*<td>protection<\/td>/);
  await db.prepare("DELETE FROM prayers WHERE session_id = 's_1234567890_3_sky'").run();
  await db.prepare("DELETE FROM npcs WHERE session_id = 's_1234567890_3_sky'").run();
  await db.prepare("DELETE FROM sessions WHERE id IN ('s_1234567890_2', 's_1234567890_3_sky')").run();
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

test('overview shows what Claude has cost this month against the budget, and thoughts today', async () => {
  const body = await (await get('/', { cookie: await cookie() })).text();
  const firstOfMonth = new Date().toISOString().slice(8, 10) === '01';
  // 1.15 + 0.08 today, and 0.02 on the first of the month (the same row's day if today is the first: then it is a conflict-free other purpose).
  assert.match(body, /\$1\.25<\/div><div class="label">Brukt på Claude denne månaden av \$200 \(1 %\)/);
  assert.match(body, /777<\/div><div class="label">Tankar i dag/);
  assert.match(body, /Kostnad per dag/);
  assert.match(body, /<td>5000<\/td>\s*<td>\$1\.1500<\/td>/);
  assert.ok(!body.includes('2020-01-01'), 'old days are not listed');
  assert.ok(firstOfMonth || body.includes('$0.0200'));
});

test('overview shows what the game has cost the database this month', async () => {
  const body = await (await get('/', { cookie: await cookie() })).text();
  assert.match(body, /<h2>Databasen<\/h2>/);
  assert.match(body, /lese om lag <b>345\u00a0000<\/b> rader \(under 0,1 %/);
  assert.match(body, /skrive om lag <b>12\u00a0500<\/b> \(under 0,1 %/);
  // 1,500 calls that day, and a thought read 280 rows
  assert.match(body, /<td>1\u00a0500<\/td>\s*<td>345\u00a0000<\/td>\s*<td>12\u00a0500<\/td>\s*<td>280<\/td>/);
  assert.ok(!body.includes('99\u00a0999\u00a0999'), 'old days are not counted');
});

test('session page shows what each villager thinks, believes, prays and tells', async () => {
  const body = await (await get('/s/s_1234567890', { cookie: await cookie() })).text();
  assert.match(body, /Tenkjer no/);
  assert.match(body, /uneasy/);
  assert.match(body, /The bread burnt &lt;script&gt;/);
  assert.match(body, /thor 8\/10/);
  assert.match(body, /white_christ 2\/10/);
  assert.match(body, /Thor, keep the dead away &lt;script&gt;/);
  assert.match(body, /ventar på svar/);
  assert.match(body, /innfridd/);
  assert.match(body, /I saw blood on the newcomer &lt;script&gt;/);
  assert.match(body, /Hush!/);
  assert.match(body, /til Aud/);
  assert.match(body, /om spelaren/);
  assert.match(body, /ikkje sagt enno/);
  assert.match(body, /Snakkar med: odin/);
  assert.match(body, /1 bøn ventar på svar/);
});

test('session page shows what the village has built, its couples and its children', async () => {
  const body = await (await get('/s/s_1234567890', { cookie: await cookie() })).text();
  assert.match(body, /Bygda byggjer og veks/);
  assert.match(body, /Det byggjarane har reist \(2\)/);
  assert.match(body, /heilagdom <span class="dim">til Tor<\/span>/);
  assert.match(body, /Thor&#39;s Stone &lt;script&gt;/);
  assert.match(body, /ferdig dag 6/);
  assert.match(body, /the walls<br><span class="dim">tømmer: 2 av 5 lass ligg der<\/span>/);
  assert.match(body, /Par \(1\)/);
  assert.match(body, /ventar barn dag 10/);
  assert.match(body, /Born \(1\)/);
  assert.match(body, /Dagny <span class="dim">\(jente\)<\/span>/);
  assert.match(body, /Laughs a lot &lt;script&gt;/);
  assert.match(body, /«I can whistle\.»/);
  // (a part that cannot be read is left out, and the rest of the page still shows)
  assert.doesNotMatch(body, /Fødde i bygda og vaksne no/);
  assert.doesNotMatch(body, /<script>alert/);
});

test('session page shows what a god said inside a head or in a dream', async () => {
  const none = await (await get('/s/s_1234567890', { cookie: await cookie() })).text();
  assert.doesNotMatch(none, /Gudens røyst og draumar/);
  const put = (type, note) => db.prepare(`INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
    VALUES ('s_1234567890', 'villager_Lucia', 'chat', 'thor', ?, 'curious', 9, ?, 4, ?)`).bind(type, note, Date.now()).run();
  await put('god_voice', 'The voice of Thor spoke inside my own head, and nobody else heard it: "Come <script>alert(1)</script>"');
  await put('god_dream', 'Thor came to me in a dream more real than waking, and said: "Sow."');
  const body = await (await get('/s/s_1234567890', { cookie: await cookie() })).text();
  assert.match(body, /Gudens røyst og draumar \(2\)/);
  assert.match(body, /<span class="tag">røyst i hovudet<\/span>/);
  assert.match(body, /<span class="tag">draum<\/span>/);
  assert.match(body, /and said: &quot;Sow\.&quot;/);
  assert.doesNotMatch(body, /<script>alert\(1\)/);
  await db.prepare("DELETE FROM memories WHERE session_id = 's_1234567890' AND event_type IN ('god_voice', 'god_dream')").run();
});

test('session page shows the dead: how each died, who did it, and what went with them', async () => {
  const body = await (await get('/s/s_1234567890', { cookie: await cookie() })).text();
  assert.match(body, /Dei døde \(3\)/);
  assert.match(body, /<td>Signe <span class="tag mortal">menneske<\/span><\/td>[\s\S]{0,200}<td>31<\/td>\s*<td><span class="tag game">ikkje enno: ein gud kan vekkje<\/span><\/td>\s*<td>2<\/td>/);
  assert.match(body, /I den timen kan ein gud vekkje den døde/);
  assert.match(body, /<td>8<\/td>\s*<td>Old Tomas &lt;script&gt;[^<]* <span class="tag mortal">menneske<\/span><\/td>\s*<td>drepen <span class="dim">\(axe &lt;script&gt;[^<]*\)<\/span><\/td>\s*<td>spelaren<\/td>\s*<td>74<\/td>\s*<td>212<\/td>\s*<td>3<\/td>/);
  assert.match(body, /<td>Varney <span class="tag vampire">vampyr<\/span><\/td>\s*<td>brend av sola<\/td>\s*<td><span class="dim">ingen, eller ukjent<\/span><\/td>\s*<td><\/td>\s*<td>40<\/td>\s*<td>1<\/td>\s*<td>1 barn av blodet<\/td>/);
  // On the villager's own block: the cause where the game has said it, the old mark where it has not.
  assert.match(body, /<span class="tag">død dag 8: drepen<\/span>/);
  assert.match(body, /død og gravlagd, dag 3/);
  assert.match(body, /Det andre hugsar om den døde blir verande/);
  assert.doesNotMatch(body, /<script>alert/);
});

test('session page shows lasting beliefs, what the village makes of the player, gatherings and the saga', async () => {
  const body = await (await get('/s/s_1234567890', { cookie: await cookie() })).text();
  assert.match(body, /Kva bygda meiner/);
  assert.match(body, /<td>spelaren<\/td>\s*<td><span class="tag game">dårleg omtala<\/span><\/td>/);
  assert.match(body, /har kome til å tru \(2\)/);
  assert.match(body, /The newcomer struck Aud, and I will not forget it &lt;script&gt;/);
  assert.match(body, /seg sjølv/);
  assert.match(body, /Samlingar \(2\)/);
  // The night walker's case: who was accused on what proofs, and whether it was right.
  assert.match(body, /Nattgangaren: skuldingar på tinget \(1\)/);
  assert.match(body, /<div>Somebody &lt;b&gt;tall&lt;\/b&gt; walked north\.<\/div>/);
  assert.match(body, /ja, vampyr/);
  assert.match(body, /driven ut av dalen/);
  assert.match(body, /<td>ting<\/td>\s*<td>spelaren<\/td>/);
  assert.match(body, /fredlaus/);
  assert.match(body, /gravferd/);
  assert.match(body, /kalla saman/);
  assert.match(body, /død og gravlagd, dag 3/);
  assert.match(body, /Det som har hendt i verda \(1\)/);
  assert.match(body, /Aud was laid in the ground &lt;script&gt;/);
  // The world's book: the finished pages, with who wrote them; a page that was only begun is not shown.
  assert.match(body, /Verdsboka: det forteljarane har skrive \(1\)/);
  assert.match(body, /Aud <span class="dim">\(skald\)<\/span>/);
  assert.match(body, /Blood on the well-stones,\nthe stranger struck\. &lt;script&gt;/);
  // What talks led to: what a villager said they would do, in plain words, and how it went.
  assert.match(body, /Det samtalane førte til \(2\)/);
  assert.match(body, /<td>gå med bod til Lucia [^,]*, så vente på spelaren ved boathouse<\/td>\s*<td>venta forgjeves<\/td>/);
  assert.match(body, /<td>thor<\/td>\s*<td><\/td>\s*<td><span class="tag game">held på<\/span><\/td>/);
  // Errands the AI wrote for the story screen: what, by whom, with which model, at what cost, and whether the game took it.
  assert.match(body, /Ærend AI-en har skrive til historia \(2\)/);
  assert.match(body, /<td>The tongs &lt;script&gt;<\/td>\s*<td class="text">Aud asks you to find them\.<\/td>\s*<td>leite, så snakke med nokon, så eit val<\/td>\s*<td>den vesle \(Haiku\)<\/td>\s*<td>\$0\.0007<\/td>\s*<td><span class="tag">fullført<\/span> <span class="dim">spelaren valde: «Tell &lt;him&gt;»<\/span><\/td>/);
  assert.match(body, /<td>den store \(Opus\)<\/td>\s*<td>\$0\.0280<\/td>\s*<td>avvist av spelet <span class="dim">\(step 1: no such place: &lt;script&gt;\)<\/span><\/td>/);
  // The evenings by the fire: the finished one, with what was called out where it was called; and the stones over the dead.
  assert.match(body, /Kveldane ved elden: det skalden har fortalt \(1\)/);
  assert.match(body, /om det som har hendt <span class="dim">\(om spelaren\)<\/span>/);
  assert.match(body, /Hear me!\n    Lucia[^\n]*: Louder! &lt;script&gt;\nOne came over the hill\./);
  assert.match(body, /Runesteinane over dei døde \(1\)/);
  assert.match(body, /Aud raised this stone after Tor, a good son\. No sea feared &lt;script&gt;him\./);
  // The telling at the end: the finished one, not one that was only begun.
  assert.match(body, /Soga til slutt: heile soga fortald til spelaren \(1\)/);
  assert.match(body, /The Saga of the Shut Door <span class="dim">\(dag 6, fortald av Aud\)<\/span>/);
  assert.match(body, /You came over the fell\. &lt;script&gt;/);
  assert.ok(!body.includes('<script>alert'));
  const overview = await (await get('/', { cookie: await cookie() })).text();
  assert.match(overview, /Natt \(det dei kjem til å tru\)/);
  assert.match(overview, /<td>31<\/td>/);
  assert.match(overview, /<th>Verdsboka<\/th>/);
  assert.match(overview, /<th>Soga til slutt<\/th>/);
  assert.match(overview, /<th>Ærend til historia<\/th>/);
  assert.match(overview, /<td>47<\/td>/);
  assert.match(overview, /<th>Kveldane \(skald, kviskring, steinar\)<\/th>/);
  assert.match(overview, /<td>53<\/td>/);
  assert.match(overview, /<td>23<\/td>/);
});

// (Only where the backend's code lies beside the dashboard, as in the repository: a copy of the dashboard folder alone skips it.)
const backendRepute = await import('../../src/repute.js').catch(() => null);

test('the dashboard reckons the village\'s view the way the backend does', { skip: backendRepute ? false : 'the backend is not beside this folder' }, () => {
  const backendStandingOf = backendRepute.standingOf;
  const moods = ['grateful', 'happy', 'loyal', 'afraid', 'angry', 'betrayed', 'suspicious', 'calm'];
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let round = 0; round < 300; round += 1) {
    const memories = Array.from({ length: rnd(14) }, () => ({ npc_id: `v${rnd(5)}`, about: 'x', mood: moods[rnd(8)], importance: 1 + rnd(10), game_day: 20 - rnd(14) }));
    const beliefs = Array.from({ length: rnd(4) }, (_, i) => ({ npc_id: `v${i}`, about: 'x', mood: moods[rnd(8)] }));
    // (the backend's two questions to the database, answered here by hand)
    const grouped = new Map();
    for (const m of memories.filter((r) => r.game_day >= 20 - 10)) {
      if (!grouped.has(m.mood)) grouped.set(m.mood, { mood: m.mood, weight: 0, who: new Set() });
      grouped.get(m.mood).weight += m.importance;
      grouped.get(m.mood).who.add(m.npc_id);
    }
    const memoryRows = [...grouped.values()].map((g) => ({ mood: g.mood, weight: g.weight, people: g.who.size }));
    const counted = new Map();
    for (const b of beliefs) counted.set(b.mood, (counted.get(b.mood) || 0) + 1);
    const beliefRows = [...counted].map(([mood, n]) => ({ mood, n }));
    assert.deepEqual(standingOf(memories, beliefs, 'x', 20), backendStandingOf(memoryRows, beliefRows), `round ${round}`);
  }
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
  const before = await db.prepare('SELECT (SELECT COUNT(*) FROM sessions) a, (SELECT COUNT(*) FROM memories) b, (SELECT COUNT(*) FROM security_log) c, (SELECT COUNT(*) FROM turns) d, (SELECT COUNT(*) FROM minds) e, (SELECT COUNT(*) FROM prayers) f, (SELECT COUNT(*) FROM tellings) g, (SELECT SUM(calls) FROM spend) h, (SELECT SUM(count) FROM rate_limits) i').first();
  for (const path of ['/', '/security', '/s/s_1234567890']) await get(path, { cookie: c });
  await login('wrong-password-wrong-password');
  const after = await db.prepare('SELECT (SELECT COUNT(*) FROM sessions) a, (SELECT COUNT(*) FROM memories) b, (SELECT COUNT(*) FROM security_log) c, (SELECT COUNT(*) FROM turns) d, (SELECT COUNT(*) FROM minds) e, (SELECT COUNT(*) FROM prayers) f, (SELECT COUNT(*) FROM tellings) g, (SELECT SUM(calls) FROM spend) h, (SELECT SUM(count) FROM rate_limits) i').first();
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

const backendFeuds = await import('../../src/feuds.js').catch(() => null);

test('the dashboard reckons a killing hatred the way the backend does', { skip: backendFeuds ? false : 'the backend is not beside this folder' }, async () => {
  const { hatreds, HATE } = await import('../src/feuds.js');
  for (const key of ['heavy', 'one', 'sum', 'lullMs', 'openMs']) assert.equal(HATE[key], backendFeuds.HATE[key], key);
  const moods = ['grateful', 'loyal', 'afraid', 'angry', 'betrayed', 'calm'];
  const verdicts = ['outlawed', 'fined', 'cleared', ''];
  const ids = ['a', 'b', 'c', 'd', 'x', 'y'];
  const living = ['a', 'b', 'c', 'd'];
  const now = 100_000_000;
  let seed = 11;
  // (the high bits: the low ones of this generator repeat too soon)
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  let some = 0;
  for (let round = 0; round < 400; round += 1) {
    const rows = Array.from({ length: rnd(14) }, () => ({ source: rnd(8) ? 'game' : 'chat', about: ids[rnd(6)], mood: moods[rnd(6)], importance: 6 + rnd(5) }));
    const dead = Array.from({ length: rnd(3) }, (_, i) => ({ npcId: ['x', 'y'][i], how: rnd(2) ? 'killed' : 'age', killer: rnd(3) ? ids[rnd(6)] : '', at: now - rnd(12) * 10 * 60 * 1000 }));
    const past = Array.from({ length: rnd(4) }, (_, i) => ({ kind: rnd(4) ? 'thing' : 'feast', about: ids[rnd(6)], state: rnd(5) ? 'over' : 'called', verdict: verdicts[rnd(4)], at: now - i * 9 * 60 * 1000 - rnd(9) * 60 * 1000 }));
    const mine = hatreds({ rows, self: 'a', dead, past, living, now });
    const theirs = backendFeuds.feudOf({ rows, self: 'a', dead, past, living, now });
    assert.deepEqual(mine.filter((f) => f.state === 'free').map((f) => f.about), theirs.deadly, `round ${round}`);
    assert.deepEqual(Object.fromEntries(mine.filter((f) => f.state !== 'free').map((f) => [f.about, f.state])), theirs.held, `round ${round}`);
    some += mine.length;
  }
  assert.ok(some > 40, `only ${some} hatreds in the rounds: the test tries too little`);
});

test('session page shows who hates whom enough to kill', async () => {
  let body = await (await get('/s/s_1234567890', { cookie: await cookie() })).text();
  assert.doesNotMatch(body, /Blodhemn/);
  const now = Date.now();
  await db.batch([
    db.prepare("INSERT INTO npcs (session_id, npc_id, name, kind, core, created_at) VALUES ('s_1234567890', 'villager_Ragna', 'Ragna', 'mortal', '{}', ?)").bind(now),
    db.prepare(`INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
                VALUES ('s_1234567890', 'villager_Ragna', 'game', 'villager_Lucia', 'done_to_me', 'angry', 10, 'She killed my father.', 9, ?)`).bind(now),
    // (what was only said in a talk is never cause to kill)
    db.prepare(`INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
                VALUES ('s_1234567890', 'villager_Lucia', 'chat', 'villager_Ragna', 'threat', 'angry', 10, 'They say she is a thief.', 9, ?)`).bind(now),
  ]);
  body = await (await get('/s/s_1234567890', { cookie: await cookie() })).text();
  assert.match(body, /Blodhemn: hat som kan drepe \(1\)/);
  assert.match(body, /<td>Ragna<\/td>\s*<td>Lucia &lt;script&gt;[^<]*<\/td>\s*<td>10<\/td>\s*<td>10<\/td>\s*<td><span class="tag game">ingenting: kan drepe når dei møtest<\/span><\/td>/);
});

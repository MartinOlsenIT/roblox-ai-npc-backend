// Saves: one player, several worlds. Nothing may cross from one save to another
// or from one player to another, and a deleted save takes all of its world with it.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { WORLD_TABLES, LEFT_ALONE, sessionFitsPlayer } from '../src/saves.js';

const GAME_SECRET = 'test-game-secret';
const SCHEMA = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

let mf;
let db;
let claudeCalls = [];
let claudeReply;

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'test-db-saves' },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'x', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', KEPT_SECONDS: '0', KEEP_CHAT_MEMORY: 'true' },
    outboundService: async (request) => {
      const body = await request.json();
      claudeCalls.push(body);
      return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: body.tool_choice.name, input: claudeReply }] });
    },
  }));
  db = await mf.getD1Database('DB');
  const statements = SCHEMA
    .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  for (const sql of statements) await db.prepare(sql).run();
});

after(async () => { if (mf) await mf.dispose(); });

const post = (path, body) => mf.dispatchFetch('http://backend.test' + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-game-secret': GAME_SECRET },
  body: JSON.stringify(body),
});
const count = async (table, sessionId) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ?`).bind(sessionId).first()).n;

// The tables of schema.sql that have a session_id column.
function tablesWithSession() {
  const found = [];
  for (const m of SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g)) {
    if (/^\s*session_id\s/m.test(m[2])) found.push(m[1]);
  }
  return found;
}

// One row in a table for a world, whatever the table's columns are. n keeps the two worlds' rows apart where a key is a number.
async function plant(table, sessionId, n) {
  const columns = (await db.prepare(`PRAGMA table_info(${table})`).all()).results
    .filter((c) => !(c.name === 'id' && c.pk));
  const values = columns.map((c) => (c.name === 'session_id' ? sessionId : /INT/i.test(c.type) ? n : `x${n}`));
  await db.prepare(`INSERT INTO ${table} (${columns.map((c) => c.name).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).bind(...values).run();
}

test('every table that holds something of a world is on the list a deleted save empties', () => {
  const inSchema = tablesWithSession();
  assert.ok(inSchema.length >= 20, 'the schema was read');
  const listed = new Set([...WORLD_TABLES, ...LEFT_ALONE]);
  assert.deepEqual(inSchema.filter((t) => !listed.has(t)), [], 'a table with session_id is neither emptied nor left alone on purpose (src/saves.js)');
  assert.deepEqual([...listed].filter((t) => !inSchema.includes(t)), [], 'the list names a table the schema does not have');
  assert.equal(new Set(WORLD_TABLES).size, WORLD_TABLES.length);
});

test('a deleted save takes every row of its world, and leaves the same player\'s other save whole', async () => {
  const now = Date.now();
  for (const [sessionId, n] of [['s_500', 1], ['s_500_2', 2]]) {
    await db.prepare('INSERT INTO sessions (id, player_id, created_at, last_seen, ended_at) VALUES (?, ?, ?, ?, ?)').bind(sessionId, '500', now, now, n === 1 ? now : null).run();
    for (const table of [...WORLD_TABLES, ...LEFT_ALONE]) await plant(table, sessionId, n);
    await db.prepare('INSERT INTO rate_limits (key, last_at, day, count) VALUES (?, ?, ?, ?)').bind(`t:${sessionId}:2026-12-29`, now, '2026-12-29', 7).run();
  }
  await db.prepare('INSERT INTO rate_limits (key, last_at, day, count) VALUES (?, ?, ?, ?)').bind('p:500', now, '2026-12-29', 3).run();
  await db.prepare("INSERT INTO kept (session_id, what, value, at) VALUES ('', 'spend:2026-12', '{}', ?)").bind(now).run();

  // (s_500 has ended: it is forgotten all the same)
  const res = await post('/session/forget', { sessionId: 's_500', playerId: '500' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, found: true });

  for (const table of WORLD_TABLES) {
    assert.equal(await count(table, 's_500'), 0, `${table} still holds the deleted save`);
    assert.equal(await count(table, 's_500_2'), 1, `${table} lost the other save's row`);
  }
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id = 's_500'").first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id = 's_500_2'").first()).n, 1);
  const limits = (await db.prepare("SELECT key FROM rate_limits WHERE key LIKE '%500%' ORDER BY key").all()).results.map((r) => r.key);
  assert.deepEqual(limits, ['p:500', 't:s_500_2:2026-12-29'], 'the world\'s own counters go, the player\'s own and the other save\'s stay');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM kept WHERE session_id = ''").first()).n, 1, 'the month\'s spend is nobody\'s world');
  // The owner's log keeps what it had, and says that the save was deleted.
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM security_log WHERE session_id = 's_500' AND kind = 'save_forgotten'").first()).n, 1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM security_log WHERE session_id = 's_500' AND kind = 'x1'").first()).n, 1);

  // Asked again (the game tries again after a failed try): nothing left to do, and no error.
  const again = await post('/session/forget', { sessionId: 's_500', playerId: '500' });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { ok: true, found: false });
});

test('nobody deletes another player\'s save', async () => {
  const now = Date.now();
  await db.prepare('INSERT INTO sessions (id, player_id, created_at, last_seen) VALUES (?, ?, ?, ?)').bind('s_600', '600', now, now).run();
  await plant('memories', 's_600', 1);
  const res = await post('/session/forget', { sessionId: 's_600', playerId: '601' });
  assert.equal(res.status, 403);
  assert.equal(await count('memories', 's_600'), 1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id = 's_600'").first()).n, 1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM security_log WHERE session_id = 's_600' AND kind = 'wrong_session' AND player_id = '601'").first()).n, 1);
  assert.equal((await post('/session/forget', { sessionId: 'no good!', playerId: '600' })).status, 400);
});

test('a new world named after a player can only be made by that player', async () => {
  assert.equal(sessionFitsPlayer('s_4242', '4242'), true);
  assert.equal(sessionFitsPlayer('s_4242_2', '4242'), true);
  assert.equal(sessionFitsPlayer('s_4242_0', '4242'), true);
  assert.equal(sessionFitsPlayer('s_4242_2', '424'), false);
  assert.equal(sessionFitsPlayer('s_4242', '42'), false);
  assert.equal(sessionFitsPlayer('s_42420', '4242'), false);
  assert.equal(sessionFitsPlayer('s_errandsample_a1', 'errandsample_a1'), true);
  assert.equal(sessionFitsPlayer('sess_1', '4242'), true, 'ids of another shape are not named after anybody');

  const npc = { npcId: 'villager_Ketil', name: 'Ketil', kind: 'mortal', core: { job: 'smith' } };
  const thief = await post('/npc/register', { sessionId: 's_700_2', playerId: '701', ...npc });
  assert.equal(thief.status, 403);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id = 's_700_2'").first()).n, 0);
  assert.equal(await count('npcs', 's_700_2'), 0);
  assert.equal((await post('/npc/register', { sessionId: 's_700_2', playerId: '700', ...npc })).status, 200);

  // A world from before this rule keeps working for the player it belongs to, whatever it is called.
  const now = Date.now();
  await db.prepare('INSERT INTO sessions (id, player_id, created_at, last_seen) VALUES (?, ?, ?, ?)').bind('s_test', 'somebody', now, now).run();
  assert.equal((await post('/npc/register', { sessionId: 's_test', playerId: 'somebody', ...npc })).status, 200);
});

test('what a villager remembers in one save is not there in the same player\'s other save', async () => {
  const one = { sessionId: 's_4242', playerId: '4242', npcId: 'villager_Tomas' };
  const two = { ...one, sessionId: 's_4242_2' };
  const scene = { place: 'gate', targets: ['player'], gameDay: 3 };
  for (const ids of [one, two]) {
    assert.equal((await post('/npc/register', { ...ids, name: 'Old Tomas', kind: 'mortal', core: { job: 'night watchman' } })).status, 200);
  }

  // In the first save the player greets him, and he remembers it.
  claudeReply = { say: 'Evening.', action: 'none', target: 'nobody' };
  assert.equal((await post('/npc/message', { ...one, message: 'Good evening.', scene })).status, 200);
  claudeReply = { event_type: 'befriended', mood: 'happy', importance: 6, note: 'A polite stranger greeted me at the gate.', about: '4242' };
  assert.equal((await post('/npc/end-conversation', { ...one, gameDay: 3 })).status, 200);
  await post('/npc/event', { ...one, eventType: 'attacked_by', about: '4242', importance: 9, gameDay: 4 });
  assert.equal(await count('memories', 's_4242'), 2);
  assert.equal(await count('memories', 's_4242_2'), 0);

  // In the second save the same villager has never met him.
  claudeCalls = [];
  claudeReply = { say: 'Who are you?', action: 'none', target: 'nobody' };
  assert.equal((await post('/npc/message', { ...two, message: 'Good evening.', scene: { ...scene, gameDay: 9 } })).status, 200);
  // (what he is told of his own life is in the last message; the rest is the same book and tools for everybody)
  const toldInTwo = claudeCalls[0].messages.at(-1).content;
  assert.match(toldInTwo, /\(nothing yet\)/);
  assert.doesNotMatch(toldInTwo, /polite stranger|became my friend|attacked/i);
  assert.doesNotMatch(JSON.stringify(claudeCalls[0]), /polite stranger/);

  // Back in the first save he still knows.
  claudeCalls = [];
  claudeReply = { say: 'You again!', action: 'none', target: 'nobody' };
  assert.equal((await post('/npc/message', { ...one, message: 'Good evening.', scene: { ...scene, gameDay: 9 } })).status, 200);
  assert.match(claudeCalls[0].messages.at(-1).content, /polite stranger/);

  // The second save is deleted: the first is whole, and its villager still remembers.
  assert.equal((await post('/session/forget', { sessionId: 's_4242_2', playerId: '4242' })).status, 200);
  assert.equal(await count('npcs', 's_4242_2'), 0);
  assert.equal(await count('memories', 's_4242'), 2);
  assert.equal(await count('npcs', 's_4242'), 1);
});

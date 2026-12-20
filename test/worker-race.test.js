// Many messages arriving at the same moment. The limits must hold even then:
// checking a counter and raising it must be one step, or a burst of parallel
// requests all read the old value and all get through.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const GAME_SECRET = 'test-game-secret';
const SRC = fileURLToPath(new URL('../src/', import.meta.url));

function makeWorker(dbName, bindings) {
  const state = { calls: 0 };
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [
      { type: 'ESModule', path: SRC + 'index.js' },
      { type: 'ESModule', path: SRC + 'lib.js' },
    ],
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: dbName },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'x', ANTHROPIC_API_KEY: 'sk-test', ...bindings },
    outboundService: async (request) => {
      const body = await request.json();
      state.calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20)); // Claude takes a moment
      return Response.json({ content: [{ type: 'tool_use', name: body.tool_choice.name, input: { say: 'Aye.', action: 'none', target: 'nobody' } }] });
    },
  }));
  return { mf, state };
}

async function setUp(mf) {
  const db = await mf.getD1Database('DB');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  const statements = schema
    .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  for (const sql of statements) await db.prepare(sql).run();
  return db;
}

const post = (mf, path, body) => mf.dispatchFetch('http://backend.test' + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-game-secret': GAME_SECRET },
  body: JSON.stringify(body),
});

const ids = { sessionId: 'sess_1', playerId: '4242', npcId: 'guard_01' };
const register = { ...ids, name: 'Old Tomas', kind: 'mortal', core: { job: 'night watchman' } };
const message = { ...ids, message: 'Good evening.', scene: { place: 'gate', targets: ['player'], gameDay: 3 } };

const burst = (mf, n) => Promise.all(Array.from({ length: n }, () => post(mf, '/npc/message', message)));

let cooldown;
let daily;
let global;

before(async () => {
  cooldown = makeWorker('race-cooldown', { COOLDOWN_MS: '60000' });
  daily = makeWorker('race-daily', { COOLDOWN_MS: '0', PER_PLAYER_DAILY: '3' });
  global = makeWorker('race-global', { COOLDOWN_MS: '0', GLOBAL_DAILY: '3' });
  for (const w of [cooldown, daily, global]) {
    w.db = await setUp(w.mf);
  }
});

after(async () => {
  for (const w of [cooldown, daily, global]) if (w && w.mf) await w.mf.dispose();
});

beforeEach(async () => {
  for (const w of [cooldown, daily, global]) {
    w.state.calls = 0;
    for (const table of ['sessions', 'npcs', 'turns', 'memories', 'rate_limits', 'security_log']) {
      await w.db.prepare(`DELETE FROM ${table}`).run();
    }
    await post(w.mf, '/npc/register', register);
  }
});

test('ten messages at once during the cooldown: only one reaches Claude', async () => {
  const responses = await burst(cooldown.mf, 10);
  const ok = responses.filter((r) => r.status === 200).length;
  assert.equal(ok, 1);
  assert.equal(cooldown.state.calls, 1);
  const refused = await Promise.all(responses.filter((r) => r.status === 429).map((r) => r.json()));
  assert.ok(refused.every((r) => r.reason === 'cooldown'));
  // Waiting a moment is normal play, not an attack, so it is not logged.
  assert.equal((await cooldown.db.prepare('SELECT COUNT(*) AS n FROM security_log').first()).n, 0);
});

test('ten messages at once with 3 left today: at most 3 reach Claude', async () => {
  const responses = await burst(daily.mf, 10);
  const refused = await Promise.all(responses.filter((r) => r.status === 429).map((r) => r.json()));
  assert.ok(refused.length >= 7 && refused.every((r) => r.reason === 'player_daily'));
  assert.ok(daily.state.calls <= 3, `Claude was called ${daily.state.calls} times`);
  const row = await daily.db.prepare("SELECT count FROM rate_limits WHERE key = 'p:4242'").first();
  assert.ok(row.count <= 3, `player counter is ${row.count}`);
});

test('ten messages at once with the global cap at 3: at most 3 reach Claude', async () => {
  const responses = await burst(global.mf, 10);
  const refused = await Promise.all(responses.filter((r) => r.status === 429).map((r) => r.json()));
  assert.ok(refused.length >= 7 && refused.every((r) => r.reason === 'global_daily'));
  const row = await global.db.prepare("SELECT count FROM rate_limits WHERE key = 'global'").first();
  assert.ok(row.count <= 3, `global counter is ${row.count}`);
  assert.ok(global.state.calls <= 3, `Claude was called ${global.state.calls} times`);
});

test('a refused message does not use up the player\'s allowance', async () => {
  await burst(daily.mf, 10);
  const row = await daily.db.prepare("SELECT count FROM rate_limits WHERE key = 'p:4242'").first();
  assert.equal(row.count, daily.state.calls);
});

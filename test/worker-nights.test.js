// The night's work, end to end: at the first thought of a new day a villager
// turns the day over and settles what they now hold true about the people in
// it; the beliefs then go with every thought and talk. The real Worker, a real
// local database, and a fake Claude.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { nightDue, sanitizeNight, pickBeliefs } from '../src/nights.js';

const GAME_SECRET = 'test-game-secret';
const USAGE = { input_tokens: 700, cache_read_input_tokens: 3000, output_tokens: 200 };

let mf;
let db;
let calls;
let answer;

const STEP = { do: 'work', at: 'boathouse', with: 'nobody', say: '', reply: '', about: 'nobody', deed: 'none' };
const PLAIN = { thought: 'The nets are torn.', mood: 'calm', steps: [STEP], pray_to: 'nobody', pray_for: 'nothing', prayer: '', hail: '', gasp: '', if_i_bump: '', if_bumped: '' };
const NIGHT = { beliefs: [
  { about: 'villager_Aud', belief: 'I owe Aud for standing by me when the stranger came at me.', mood: 'grateful' },
  { about: 'the_newcomer', belief: 'I do not trust the newcomer, since he struck me for no reason.', mood: 'angry' },
  { about: 'villager_Nobody', belief: 'This one does not exist and must not be kept.', mood: 'calm' },
  { about: 'self', belief: 'I am not as young as I was, and <b>everybody</b> saw it.', mood: 'sad' },
] };

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'nights' },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'a', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', KEPT_SECONDS: '0', THINK_COOLDOWN_MS: '0', CONTENT_RATING: 'restricted', KEEP_CHAT_MEMORY: 'false' },
    outboundService: async (request) => {
      const body = await request.json();
      calls.push(body);
      const input = answer[body.tool_choice.name];
      if (!input) return new Response('{"error":"boom"}', { status: 500 });
      return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: body.tool_choice.name, input }], usage: USAGE });
    },
  }));
  db = await mf.getD1Database('DB');
  const sql = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8')
    .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  for (const s of sql) await db.prepare(s).run();
});
after(async () => { await mf.dispose(); });

const post = async (path, body) => {
  const r = await mf.dispatchFetch('http://backend.test' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-game-secret': GAME_SECRET }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
};
const me = { sessionId: 's_4242', playerId: '4242' };
const villager = (name, core) => ({ ...me, npcId: `villager_${name}`, name, kind: 'mortal', core });
const think = (gameDay, scene = {}) => post('/npc/think', {
  ...me, npcId: 'villager_Ketil',
  scene: { place: 'well', places: ['well', 'boathouse', 'home'], people: ['villager_Aud'], gameDay, hour: 7, near: true, eyes: true, ...scene },
});
const rows = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const remember = (about, note, gameDay, importance = 6) => db.prepare(
  "INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES ('s_4242', 'villager_Ketil', 'game', ?, 'saw_deed', 'angry', ?, ?, ?, 1)",
).bind(about, importance, note, gameDay).run();
const nights = () => calls.filter((c) => c.tool_choice.name === 'npc_night');
const thoughts = () => calls.filter((c) => c.tool_choice.name === 'npc_think');
// The night's work goes on after the answer has gone out.
const until = async (f) => { for (let i = 0; i < 60; i++) { if (await f()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

beforeEach(async () => {
  calls = [];
  answer = { npc_think: PLAIN, npc_night: NIGHT, npc_act: { say: 'Aye.', action: 'none', target: 'none', mood: 'calm' } };
  for (const t of ['sessions', 'npcs', 'turns', 'memories', 'rate_limits', 'security_log', 'minds', 'tellings', 'prayers', 'faith', 'talks', 'spend', 'beliefs', 'nights']) await db.prepare(`DELETE FROM ${t}`).run();
  for (const v of [villager('Ketil', { job: 'net mender' }), villager('Aud', { job: 'weaver' })]) await post('/npc/register', v);
});

test('the first thought of a new day settles what the day before left behind', async () => {
  await remember('4242', 'It was done to me: the newcomer struck me.', 2, 8);
  await remember('villager_Aud', 'I saw it myself: Aud stepped between us.', 2);
  await remember('villager_Aud', 'Something from this very morning.', 3);
  assert.equal((await think(3)).status, 200);
  assert.ok(await until(async () => (await rows('SELECT 1 FROM beliefs')).length === 3));
  assert.equal(nights().length, 1);
  const asked = nights()[0].messages.at(-1).content;
  assert.match(asked, /It is the morning of day 3\./);
  assert.match(asked, /the newcomer struck me/);
  assert.match(asked, /- the_newcomer: the newcomer/);
  assert.match(asked, /- villager_Aud: Aud/);
  // What happened this morning waits for tonight, and the player's id never gets to the AI.
  assert.equal(/this very morning/.test(asked), false);
  assert.equal(/4242/.test(JSON.stringify(nights()[0].messages)), false);
  const kept = await rows('SELECT about, belief, mood, game_day FROM beliefs ORDER BY about');
  assert.deepEqual(kept.map((b) => b.about), ['4242', 'self', 'villager_Aud']);
  assert.equal(kept[1].belief, 'I am not as young as I was, and beverybody/b saw it.');
  assert.equal(kept[2].game_day, 3);
  // It is paid for as its own kind of call.
  assert.equal((await rows("SELECT calls FROM spend WHERE purpose = 'night'"))[0].calls, 1);

  // The same day again: no second night, and the beliefs are in the thought, those who are here first.
  await think(3);
  assert.equal(nights().length, 1);
  const prompt = thoughts().at(-1).messages.at(-1).content;
  assert.match(prompt, /What I have come to hold true, after sleeping on it/);
  assert.match(prompt, /about Aud \(settled day 3, I feel grateful\): I owe Aud for standing by me/);
  assert.match(prompt, /about the newcomer \(settled day 3, I feel angry\)/);
  // And in a talk.
  await post('/npc/message', { ...me, npcId: 'villager_Ketil', message: 'Good morning.', scene: { place: 'well', targets: ['player'], gameDay: 3 } });
  assert.match(calls.at(-1).messages.at(-1).content, /about the newcomer \(settled day 3, I feel angry\): I do not trust the newcomer/);
});

test('a quiet day settles nothing, and a new belief about somebody takes the place of the old', async () => {
  await remember('villager_Aud', 'I saw it myself: Aud stepped between us.', 2);
  await remember('4242', 'It was done to me: the newcomer struck me.', 2, 8);
  await think(3);
  assert.ok(await until(async () => (await rows('SELECT 1 FROM beliefs')).length === 3));
  // Day 4: one new memory only (the one from the morning of day 3 was not there this time).
  await remember('villager_Aud', 'Aud lent me twine.', 3, 3);
  await think(4);
  assert.ok(await until(async () => (await rows('SELECT game_day FROM nights'))[0].game_day === 4));
  assert.equal(nights().length, 1);
  // Day 5: two more, and Aud has turned on him.
  await remember('villager_Aud', 'It was done to me: Aud spat on me.', 4, 8);
  await remember('villager_Aud', 'Aud told the whole village I cheat at the scales.', 4, 7);
  answer.npc_night = { beliefs: [{ about: 'villager_Aud', belief: 'Aud has turned on me. I will not forget the spit.', mood: 'betrayed' }] };
  await think(5);
  assert.ok(await until(async () => (await rows("SELECT belief FROM beliefs WHERE about = 'villager_Aud'"))[0].belief.startsWith('Aud has turned')));
  assert.equal(nights().length, 2);
  const asked = nights()[1].messages.at(-1).content;
  assert.match(asked, /about Aud \(settled day 3, I feel grateful\): I owe Aud/);
  assert.match(asked, /Aud lent me twine/);
  assert.match(asked, /Aud spat on me/);
  assert.equal(/the newcomer struck me/.test(asked.split('What has happened since')[1]), false);
  assert.equal((await rows('SELECT 1 FROM beliefs')).length, 3);
});

test('a night that fails costs nothing but the night, and beliefs go when the chat memories go', async () => {
  await remember('villager_Aud', 'I saw it myself: Aud stepped between us.', 2);
  await remember('4242', 'It was done to me: the newcomer struck me.', 2, 8);
  delete answer.npc_night;
  assert.equal((await think(3)).status, 200);
  assert.ok(await until(async () => nights().length === 1));
  assert.equal((await rows('SELECT 1 FROM beliefs')).length, 0);
  answer.npc_night = NIGHT;
  await remember('villager_Aud', 'Aud lent me twine.', 3, 3);
  await remember('villager_Aud', 'Aud mended my coat.', 3, 3);
  await think(4);
  assert.ok(await until(async () => (await rows('SELECT 1 FROM beliefs')).length === 2));
  assert.equal((await post('/session/end', me)).status, 200);
  assert.equal((await rows('SELECT 1 FROM beliefs')).length, 0);
  assert.equal((await rows('SELECT 1 FROM nights')).length, 0);
});

test('the rules of the night', () => {
  const m = (id, gameDay) => ({ id, gameDay, about: 'villager_Aud', importance: 5 });
  assert.equal(nightDue({ today: 3, night: { gameDay: 3, memoryId: 0 }, fresh: [m(1, 2), m(2, 2)] }), 'no');
  assert.equal(nightDue({ today: 3, night: null, fresh: [m(1, 2), m(2, 2)] }), 'settle');
  assert.equal(nightDue({ today: 3, night: null, fresh: [m(1, 3), m(2, 3)] }), 'skip');
  assert.equal(nightDue({ today: 4, night: { gameDay: 3, memoryId: 2 }, fresh: [m(3, 3)] }), 'skip');
  assert.equal(nightDue({ today: 4, night: { gameDay: 3, memoryId: 2 }, fresh: [{ ...m(3, 3), importance: 8 }] }), 'settle');
  assert.equal(sanitizeNight(null, { allowed: [], playerId: '1' }), null);
  const five = Array.from({ length: 6 }, (_, i) => ({ about: `villager_${i}`, belief: 'A long enough belief.', mood: 'calm' }));
  assert.equal(sanitizeNight({ beliefs: five }, { allowed: five.map((b) => b.about), playerId: '1' }).length, 4);
  assert.deepEqual(sanitizeNight({ beliefs: [{ about: 'village', belief: 'short', mood: 'calm' }, { about: 'village', belief: 'These are hard times for us.', mood: 'odd' }] }, { allowed: [], playerId: '1' }),
    [{ about: 'village', belief: 'These are hard times for us.', mood: 'calm' }]);
  const picked = pickBeliefs([{ about: 'a', gameDay: 9 }, { about: 'b', gameDay: 2 }, { about: 'c', gameDay: 5 }], { nearIds: ['b'], limit: 2 });
  assert.deepEqual(picked.map((b) => b.about), ['b', 'a']);
});

test('small things a villager saw are forgotten in the night once they are two hours old, and nothing else is', async () => {
  await db.prepare("DELETE FROM memories WHERE session_id = 's_4242'").run();
  await db.prepare("DELETE FROM nights WHERE session_id = 's_4242'").run();
  const old = Date.now() - 3 * 3600 * 1000;
  const put = (source, importance, note, at, npc = 'villager_Ketil') => db.prepare(
    "INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES ('s_4242', ?, ?, '4242', 'saw_deed', 'happy', ?, ?, 20, ?)",
  ).bind(npc, source, importance, note, at).run();
  await put('game', 2, 'small and old', old);
  await put('game', 4, 'small and old too', old);
  await put('game', 3, 'small but from this hour', Date.now() - 600 * 1000);
  await put('game', 5, 'done to me, and old', old);
  await put('game', 9, 'heavy and old', old);
  await put('chat', 2, 'a small talk, and old', old);
  await put('gossip', 2, 'a small rumour, and old', old);
  await put('game', 2, 'small and old, but another villager\'s', old, 'villager_Aud');
  assert.equal((await think(21)).status, 200);
  assert.ok(await until(async () => (await rows("SELECT 1 FROM memories WHERE note = 'small and old'")).length === 0));
  assert.deepEqual((await rows("SELECT note FROM memories WHERE session_id = 's_4242' ORDER BY id")).map((m) => m.note), [
    'small but from this hour', 'done to me, and old', 'heavy and old', 'a small talk, and old', 'a small rumour, and old', 'small and old, but another villager\'s',
  ]);
  // The night had them before they went: what was worth keeping is settled as what the villager holds true.
  assert.match(nights().at(-1).messages.at(-1).content, /small and old/);
});

test('a night that fails forgets nothing', async () => {
  await db.prepare("DELETE FROM memories WHERE session_id = 's_4242'").run();
  await db.prepare("DELETE FROM nights WHERE session_id = 's_4242'").run();
  const old = Date.now() - 3 * 3600 * 1000;
  for (const note of ['a small thing', 'another small thing']) {
    await db.prepare(
      "INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES ('s_4242', 'villager_Ketil', 'game', '4242', 'saw_deed', 'happy', 2, ?, 30, ?)",
    ).bind(note, old).run();
  }
  answer.npc_night = null;   // the AI gives no answer this night
  assert.equal((await think(31)).status, 200);
  assert.ok(await until(async () => (await rows('SELECT game_day FROM nights'))[0]?.game_day === 31 && nights().length === 1));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal((await rows("SELECT 1 FROM memories WHERE session_id = 's_4242'")).length, 2);
});

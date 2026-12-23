// The villagers' own lives, end to end: the real Worker, a real local database,
// and a fake Claude that answers what each test needs.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';

const GAME_SECRET = 'test-game-secret';
const ADMIN_TOKEN = 'test-admin-token';
const USAGE = { input_tokens: 700, cache_read_input_tokens: 3000, output_tokens: 200 }; // costs 200 millionths

let mf;
let db;
let strict;   // the same Worker with small limits
let calls;
let answer;

const PLAIN = { thought: 'The nets are torn.', mood: 'calm', steps: [{ do: 'work', at: 'boathouse', with: 'nobody', say: '', reply: '', about: 'nobody' }], pray_to: 'nobody', pray_for: 'nothing', prayer: '' };
const thinks = (over = {}) => ({ npc_think: { ...PLAIN, ...over } });
const tells = (over = {}) => thinks({ steps: [{ do: 'talk_to', at: 'here', with: 'villager_Aud', say: 'I saw blood on the stranger.', reply: 'Hush!', about: 'the_stranger', ...over }] });
const prays = (over = {}) => thinks({ pray_to: 'thor', pray_for: 'protection', prayer: 'Thor, keep the dead from my door.', ...over });

function make(name, bindings) {
  return new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: name },
    bindings: { GAME_SECRET, ADMIN_TOKEN, ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', THINK_COOLDOWN_MS: '0', CONTENT_RATING: 'restricted', KEEP_CHAT_MEMORY: 'true', ...bindings },
    outboundService: async (request) => {
      const body = await request.json();
      calls.push(body);
      const input = answer[body.tool_choice.name];
      if (!input) return new Response('{"error":"boom"}', { status: 500 });
      return Response.json({ content: [{ type: 'tool_use', name: body.tool_choice.name, input }], usage: USAGE });
    },
  }));
}

const TABLES = ['sessions', 'npcs', 'turns', 'memories', 'rate_limits', 'security_log', 'minds', 'tellings', 'prayers', 'faith', 'talks', 'spend'];

async function schemaInto(worker) {
  const d = await worker.getD1Database('DB');
  const sql = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8')
    .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  for (const s of sql) await d.prepare(s).run();
  return d;
}

before(async () => {
  mf = make('minds', {});
  db = await schemaInto(mf);
  strict = make('minds-strict', { THINK_COOLDOWN_MS: '60000', THINK_PER_PLAYER_DAILY: '3', THINK_GLOBAL_DAILY: '50' });
  strict.db = await schemaInto(strict);
});
after(async () => { await mf.dispose(); await strict.dispose(); });

const send = (worker, path, body) => worker.dispatchFetch('http://backend.test' + path, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-game-secret': GAME_SECRET }, body: JSON.stringify(body),
});
const post = async (path, body) => { const r = await send(mf, path, body); return { status: r.status, body: await r.json() }; };

const me = { sessionId: 's_4242', playerId: '4242' };
const villager = (name, core) => ({ ...me, npcId: `villager_${name}`, name, kind: 'mortal', core });
const thinkBody = (over = {}, scene = {}) => ({
  ...me, npcId: 'villager_Ketil', ...over,
  scene: { place: 'well', places: ['well', 'boathouse', 'home'], people: ['villager_Aud', '4242'], gameDay: 3, hour: 22, near: true, ...scene },
});
const think = (over, scene) => post('/npc/think', thinkBody(over, scene));
const prompt = (i = -1) => calls.at(i).messages.at(-1).content;
const rows = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;

beforeEach(async () => {
  calls = [];
  answer = thinks();
  for (const w of [db, strict.db]) for (const t of TABLES) await w.prepare(`DELETE FROM ${t}`).run();
  for (const w of [mf, strict]) {
    for (const v of [villager('Ketil', { job: 'net mender', personality: 'gruff but kind', role: 'fisher' }), villager('Aud', { job: 'weaver', personality: 'gossipy' }), villager('Gorm', { job: 'herder' })]) {
      await send(w, '/npc/register', v);
    }
  }
});

// ---------- thinking ----------

test('a villager thinks and gets something to do', async () => {
  const r = await think();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    mood: 'calm', thought: 'The nets are torn.',
    steps: [{ do: 'work', at: 'boathouse', with: null, say: '', reply: '', about: null }],
    prayer: null, nextThinkIn: 45,
  });
  assert.match(prompt(), /Aud \(weaver, gossipy\)/);
});

test('a villager nobody can see thinks more seldom', async () => {
  assert.equal((await think({}, { near: false })).body.nextThinkIn, 180);
});

test('the last thought is there in the next one, and in a talk', async () => {
  answer = { ...thinks({ mood: 'afraid', thought: 'Something moved by the well.' }), npc_act: { say: 'Who is there?', action: 'none', target: 'nobody' } };
  await think();
  await think();
  assert.match(prompt(), /you felt afraid and thought: "Something moved by the well\."/);
  await post('/npc/message', { ...me, npcId: 'villager_Ketil', message: 'Good evening.', scene: { place: 'well', targets: ['player'], gameDay: 3 } });
  assert.match(prompt(), /Something moved by the well/);
});

test('talk, memory and thought all send the same tools and the same world, so Claude can reuse them', async () => {
  answer = { ...thinks(), npc_act: { say: 'Aye.', action: 'none', target: 'nobody' }, write_memory: { event_type: 'talked_with', mood: 'calm', importance: 2, note: 'We spoke.', about: 'the_stranger' } };
  await think();
  await post('/npc/message', { ...me, npcId: 'villager_Aud', message: 'Good evening.', scene: { place: 'well', targets: ['player'], gameDay: 3 } });
  await post('/npc/end-conversation', { ...me, npcId: 'villager_Aud', gameDay: 3 });
  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.deepEqual(c.tools, calls[0].tools);
    assert.deepEqual(c.system[0], calls[0].system[0]);
  }
  assert.deepEqual(calls.map((c) => c.tool_choice.name), ['npc_think', 'npc_act', 'write_memory']);
});

test('nobody can think for a villager in another player\'s world', async () => {
  const r = await think({ playerId: '9999' });
  assert.equal(r.status, 403);
  assert.equal(calls.length, 0);
});

test('a villager who was never registered does not think, and a bad request is refused', async () => {
  assert.equal((await think({ npcId: 'ghost' })).status, 404);
  assert.equal((await think({}, { hour: 99 })).status, 400);
  assert.equal(calls.length, 0);
});

test('when Claude is down the game is told to try again later', async () => {
  answer = {};
  const r = await think();
  assert.equal(r.status, 502);
  assert.equal(r.body.nextThinkIn, 180);
});

// ---------- what it costs ----------

test('what a thought really cost is written down, and the owner can read it', async () => {
  await think();
  await think();
  assert.deepEqual(await rows('SELECT purpose, calls, micro_usd FROM spend'), [{ purpose: 'think', calls: 2, micro_usd: 400 }]);
  const res = await mf.dispatchFetch('http://backend.test/admin/spend', { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
  const body = await res.json();
  assert.equal(body.month.budgetUsd, 200);
  assert.equal(body.month.spentUsd, 0.0004);
  assert.equal(body.days[0].calls, 2);
  assert.equal((await mf.dispatchFetch('http://backend.test/admin/spend')).status, 401);
});

test('when the money for thinking is used up, thinking stops but talking still works', async () => {
  const today = new Date().toISOString().slice(0, 10);
  await db.prepare("INSERT INTO spend (day, purpose, calls, micro_usd) VALUES (?, 'think', 1, 171000000)").bind(today).run();
  const r = await think();
  assert.equal(r.status, 429);
  assert.equal(r.body.reason, 'month_budget');
  answer = { npc_act: { say: 'Aye.', action: 'none', target: 'nobody' } };
  const talk = await post('/npc/message', { ...me, npcId: 'villager_Ketil', message: 'Hello.', scene: { place: 'well', targets: ['player'], gameDay: 3 } });
  assert.equal(talk.status, 200);
});

test('money spent last month does not count', async () => {
  await db.prepare("INSERT INTO spend (day, purpose, calls, micro_usd) VALUES ('2020-01-31', 'think', 1, 999000000)").run();
  assert.equal((await think()).status, 200);
});

test('ten thoughts at once for one villager: only one reaches Claude', async () => {
  const all = await Promise.all(Array.from({ length: 10 }, () => send(strict, '/npc/think', thinkBody())));
  assert.equal(all.filter((r) => r.status === 200).length, 1);
  assert.equal(calls.length, 1);
});

test('one player cannot think away the whole budget', async () => {
  await strict.db.prepare("INSERT INTO rate_limits (key, last_at, day, count) VALUES ('tp:4242', 0, ?, 3)").bind(new Date().toISOString().slice(0, 10)).run();
  const r = await send(strict, '/npc/think', thinkBody());
  assert.equal(r.status, 429);
  assert.equal((await r.json()).reason, 'player_daily');
  assert.equal(calls.length, 0);
});

test('thinking does not use up the messages a player may send', async () => {
  await think();
  assert.equal((await rows("SELECT * FROM rate_limits WHERE key IN ('p:4242', 'global')")).length, 0);
});

// ---------- gossip ----------

test('gossip is not known before the words are spoken', async () => {
  answer = tells();
  const r = await think();
  const [step] = r.body.steps;
  assert.equal(step.with, 'villager_Aud');
  assert.equal(step.reply, 'Hush!');
  assert.equal(step.about, '4242');
  assert.ok(Number.isInteger(step.tellId));
  assert.equal((await rows('SELECT * FROM memories')).length, 0);

  const told = await post('/npc/told', { ...me, tellId: step.tellId, gameDay: 3 });
  assert.deepEqual(told.body, { heard: true });
  const [m] = await rows('SELECT npc_id, source, about, event_type, note FROM memories');
  assert.deepEqual(m, { npc_id: 'villager_Aud', source: 'gossip', about: '4242', event_type: 'heard_from', note: 'Ketil told me: I saw blood on the stranger.' });
});

test('what one villager saw reaches the next, weaker each time, and shows up when they talk to the player', async () => {
  await post('/npc/event', { ...me, npcId: 'villager_Ketil', eventType: 'witnessed_feeding', about: '4242', importance: 9, gameDay: 3 });
  answer = tells();
  const first = await think();
  await post('/npc/told', { ...me, tellId: first.body.steps[0].tellId, gameDay: 3 });
  answer = tells({ with: 'villager_Gorm', say: 'Ketil saw blood on the stranger.' });
  const second = await think({ npcId: 'villager_Aud' }, { people: ['villager_Gorm'] });
  await post('/npc/told', { ...me, tellId: second.body.steps[0].tellId, gameDay: 3 });
  assert.deepEqual(await rows("SELECT npc_id, importance FROM memories WHERE source = 'gossip' ORDER BY id"), [
    { npc_id: 'villager_Aud', importance: 7 }, { npc_id: 'villager_Gorm', importance: 5 },
  ]);
  answer = { npc_act: { say: 'Stay back!', action: 'flee', target: 'nobody' } };
  await post('/npc/message', { ...me, npcId: 'villager_Gorm', message: 'Good evening.', scene: { place: 'well', targets: ['player'], gameDay: 3 } });
  assert.match(prompt(), /heard_from the stranger .*Aud told me: Ketil saw blood on the stranger\./);
});

test('a witness who is stopped before telling takes it with them', async () => {
  answer = tells();
  const r = await think();
  answer = thinks();
  await think(); // something else happened; the old plan is gone
  const told = await post('/npc/told', { ...me, tellId: r.body.steps[0].tellId, gameDay: 3 });
  assert.deepEqual(told.body, { heard: false });
  assert.equal((await rows('SELECT * FROM memories')).length, 0);
});

test('the same words are only heard once, and never in another player\'s world', async () => {
  answer = tells();
  const { tellId } = (await think()).body.steps[0];
  assert.equal((await post('/npc/told', { sessionId: 's_4242', playerId: '9999', tellId, gameDay: 3 })).status, 403);
  const both = await Promise.all([1, 2].map(() => post('/npc/told', { ...me, tellId, gameDay: 3 })));
  assert.deepEqual(both.map((b) => b.body.heard).sort(), [false, true]);
  assert.equal((await rows('SELECT * FROM memories')).length, 1);
});

// ---------- prayers ----------

test('a prayer reaches the god, and the answer stays with the villager', async () => {
  answer = prays();
  const r = await think();
  assert.equal(r.body.prayer.god, 'thor');
  assert.equal(r.body.prayer.words, 'Thor, keep the dead from my door.');

  const waiting = await post('/god/prayers', me);
  assert.deepEqual(waiting.body.prayers, [{
    id: r.body.prayer.id, npcId: 'villager_Ketil', name: 'Ketil', god: 'thor', kind: 'protection', words: 'Thor, keep the dead from my door.', gameDay: 3,
  }]);

  const a = await post('/god/answer', { ...me, prayerId: r.body.prayer.id, answer: 'granted', gameDay: 3 });
  assert.deepEqual(a.body, { answered: true, npcId: 'villager_Ketil' });
  assert.deepEqual(await rows('SELECT npc_id, god, level FROM faith'), [{ npc_id: 'villager_Ketil', god: 'thor', level: 7 }]);
  assert.equal((await post('/god/prayers', me)).body.prayers.length, 0);

  answer = thinks();
  await think();
  assert.match(prompt(), /I prayed to Thor for protection, and it was given to me\./);
  assert.match(prompt(), /Thor: strong/);
});

test('a prayer can be answered only once, and only in its own world', async () => {
  answer = prays();
  const { id } = (await think()).body.prayer;
  assert.equal((await post('/god/answer', { sessionId: 's_4242', playerId: '9999', prayerId: id, answer: 'sign', gameDay: 3 })).status, 403);
  assert.equal((await post('/god/prayers', { sessionId: 's_4242', playerId: '9999' })).status, 403);
  const both = await Promise.all(['granted', 'punished'].map((a) => post('/god/answer', { ...me, prayerId: id, answer: a, gameDay: 3 })));
  assert.deepEqual(both.map((b) => b.body.answered).sort(), [false, true]);
  assert.equal((await rows('SELECT * FROM memories')).length, 1);
});

test('nobody prays twice a day unless something shakes them', async () => {
  answer = prays();
  assert.ok((await think()).body.prayer);
  assert.equal((await think()).body.prayer, null);
  assert.ok((await think({}, { sights: [{ what: 'found_body' }] })).body.prayer);
  assert.ok((await think({}, { gameDay: 4 })).body.prayer);
});

test('silence lasts at least a whole day before it cools the faith, and never kills it', async () => {
  answer = prays();
  await think();
  answer = thinks();
  await think({}, { gameDay: 4 });
  assert.match(prompt(), /On day 3 you prayed to Thor for protection, and you have had no answer yet/);
  assert.equal((await rows('SELECT * FROM faith')).length, 0);
  await think({}, { gameDay: 5 });
  assert.deepEqual(await rows('SELECT level FROM faith'), [{ level: 4 }]);
  await think({}, { gameDay: 6 });
  assert.match(prompt(), /I prayed to Thor for protection, and heard nothing\./);
  for (let day = 10; day < 30; day += 3) {
    answer = prays();
    await think({}, { gameDay: day });
    answer = thinks();
    await think({}, { gameDay: day + 2 });
  }
  assert.deepEqual(await rows('SELECT level FROM faith'), [{ level: 3 }]);
  assert.equal((await post('/god/prayers', me)).body.prayers.length, 0);
});

// ---------- who is speaking ----------

test('a talk with Thor and a talk with the player are two different talks, and two different memories', async () => {
  const say = (message, speaker) => post('/npc/message', { ...me, npcId: 'villager_Ketil', message, speaker, scene: { place: 'well', targets: ['player'], gameDay: 3 } });
  const end = () => post('/npc/end-conversation', { ...me, npcId: 'villager_Ketil', gameDay: 3 });
  answer = {
    npc_act: { say: 'Aye.', action: 'none', target: 'nobody' },
    write_memory: { event_type: 'talked_with', mood: 'afraid', importance: 9, note: 'He spoke like thunder.', about: 'thor' },
  };
  await say('My name is Bjarni.');
  await say('I have heard your prayer.', 'thor');
  assert.match(prompt(), /Thor himself, in his own shape/);
  assert.equal(JSON.stringify(calls.at(-1).messages).includes('Bjarni'), false);
  await end();
  assert.match(prompt(), /The talk with thor is over/);
  assert.deepEqual(await rows('SELECT about FROM memories'), [{ about: 'thor' }]);

  await say('Good evening.');
  assert.match(prompt(), /The one speaking to you is the stranger/);
  assert.match(prompt(), /talked_with thor .*He spoke like thunder/);
});

test('the wanderer is not named, and an unknown speaker is refused', async () => {
  const say = (speaker) => post('/npc/message', { ...me, npcId: 'villager_Ketil', message: 'Hail.', speaker, scene: { place: 'well', targets: ['player'], gameDay: 3 } });
  answer = { npc_act: { say: 'Hail, stranger.', action: 'none', target: 'nobody' } };
  await say('wanderer');
  assert.match(prompt(), /old wanderer/);
  assert.equal(/odin/i.test(prompt()), false);
  assert.equal((await say('zeus')).status, 400);
  assert.equal((await say('constructor')).status, 400);
});

// ---------- leaving ----------

test('when the player leaves, unspoken gossip is gone and the village keeps its memory', async () => {
  answer = { ...tells() };
  const first = await think();
  await post('/npc/told', { ...me, tellId: first.body.steps[0].tellId, gameDay: 3 });
  await think();
  await post('/session/end', me);
  assert.equal((await rows('SELECT * FROM tellings')).length, 0);
  assert.equal((await rows("SELECT * FROM memories WHERE source = 'gossip'")).length, 1);
});

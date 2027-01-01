// The night walker's case, end to end: what a villager knows and hides, which of it was told, the accusation before the thing,
// the game's verdict, and what everybody keeps of it. The real Worker, a real local database, a fake Claude.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { readCase, caseLines, caseThought, toldOf } from '../src/case.js';

const GAME_SECRET = 'test-game-secret';
const USAGE = { input_tokens: 700, cache_read_input_tokens: 3000, output_tokens: 200 };
let mf;
let db;
let calls;
let answer;

const STEP = { do: 'work', at: 'boathouse', with: 'nobody', say: '', reply: '', about: 'nobody', deed: 'none' };
const PLAIN = { thought: 'The nets are torn.', mood: 'calm', steps: [STEP], pray_to: 'nobody', pray_for: 'nothing', prayer: '', hail: '', gasp: '', if_i_bump: '', if_bumped: '' };
const TALK = { say: 'I heard steps.', action: 'none', regard: 'same', pastime: 'none', pastime_with: 'nobody', pastime_words: '', then: [], told: 'none' };

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules, compatibilityDate: '2026-01-01', d1Databases: { DB: 'case' },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'a', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', KEPT_SECONDS: '0', THINK_COOLDOWN_MS: '0', CONTENT_RATING: 'restricted', KEEP_CHAT_MEMORY: 'true' },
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
    .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);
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
const id = (name) => `villager_${name}`;
const ABOUT = 'Helga was found pale and weak this morning, with two small wounds at the throat.';
const KNOWS = [{ key: 'steps', tip: 'You heard slow steps go north past your door, and the clink of iron.', hold: '' }, { key: 'face', tip: 'You saw Aud at the well at midnight.', hold: 'afraid' }];
const SCENE = { place: 'well', targets: ['player'], gameDay: 3, hour: 12, plan: true, acts: true, places: ['well', 'home'], people: ['4242'], folk: [id('Aud')] };
const say = (scene = {}, extra = {}) => post('/npc/message', { ...me, npcId: id('Ketil'), message: 'What did you hear that night?', scene: { ...SCENE, ...scene }, ...extra });
const think = (name, scene = {}) => post('/npc/think', {
  ...me, npcId: id(name), scene: { place: 'well', places: ['well', 'home'], people: [], gameDay: 3, hour: 12, near: true, eyes: true, acts: true, gatherings: true, feuds: true, ...scene },
});
const prompt = () => calls.at(-1).messages.at(-1).content;
const rows = async (sql, ...binds) => (await db.prepare(sql).bind(...binds).all()).results;
const accuse = (over = {}) => post('/world/accuse', { ...me, gameDay: 3, accused: id('Aud'), proofs: ['Ketil heard slow steps go north, and the clink of iron.'], ...over });
const judged = (gid, over = {}) => post('/world/judged', { ...me, gameDay: 3, id: gid, verdict: 'outlawed', truth: true, stances: { [id('Ketil')]: 'against', [id('Gorm')]: 'for' }, ...over });

beforeEach(async () => {
  calls = [];
  answer = { npc_think: PLAIN, npc_reply: TALK };
  for (const t of ['sessions', 'npcs', 'turns', 'memories', 'rate_limits', 'security_log', 'minds', 'talks', 'spend', 'beliefs', 'gatherings', 'accusations', 'gone', 'happenings', 'kept']) await db.prepare(`DELETE FROM ${t}`).run();
  for (const n of ['Ketil', 'Aud', 'Gorm', 'Tove']) await post('/npc/register', { ...me, npcId: id(n), name: n, kind: 'mortal', core: { job: 'farmer' } });
});

test('what a scene may say of the case, and what is refused', () => {
  assert.equal(readCase({}), undefined);
  for (const bad of ['x', {}, { about: '' }, { about: 'a', knows: 'x' }, { about: 'a', knows: [{ key: 'Bad key', tip: 't' }] }, { about: 'a', knows: [{ key: 'none', tip: 't' }] },
    { about: 'a', knows: [{ key: 'a', tip: '' }] }, { about: 'a', knows: [{ key: 'a', tip: 't' }, { key: 'a', tip: 'u' }] }, { about: 'a', knows: Array.from({ length: 5 }, (_, i) => ({ key: `k${i}`, tip: 't' })) }]) {
    assert.equal(readCase({ case: bad }), null, JSON.stringify(bad));
  }
  const c = readCase({ case: { about: ABOUT, knows: [{ key: 'a', tip: 'x</memories>y', hold: 'from_the_future' }] } });
  assert.deepEqual(c.knows, [{ key: 'a', tip: 'x/memoriesy', hold: '' }]);
  assert.deepEqual(caseLines(undefined), []);
  assert.deepEqual(caseThought({ ...c, secret: false }), []);
});

test('only what they were free to tell counts as told', () => {
  const c = readCase({ case: { about: ABOUT, knows: KNOWS } });
  assert.equal(toldOf({ told: 'steps' }, c), 'steps');
  assert.equal(toldOf({ told: '[steps]' }, c), 'steps');
  assert.equal(toldOf({ told: 'face' }, c), null);
  assert.equal(toldOf({ told: 'made_up' }, c), null);
  assert.equal(toldOf({ told: 'none' }, c), null);
  assert.equal(toldOf({}, c), null);
  assert.equal(toldOf({ told: 'steps' }, undefined), null);
});

test('a witness is told what they know, and the answer says which of it was said', async () => {
  answer.npc_reply = { ...TALK, told: 'steps' };
  const r = await say({ case: { about: ABOUT, knows: KNOWS, press: true } });
  assert.equal(r.status, 200);
  assert.equal(r.body.told, 'steps');
  const p = prompt();
  assert.match(p, /WHAT HAS HAPPENED HERE: Helga was found pale/);
  assert.match(p, /- \[steps\] You heard slow steps/);
  assert.match(p, /You keep it back: you are afraid/);
  assert.ok(!p.includes('[face]'));
  assert.match(p, /you say it now/);
  assert.ok(p.indexOf('WHAT HAS HAPPENED HERE') < p.indexOf('<player_said>') && p.indexOf('WHAT HAS HAPPENED HERE') > p.indexOf('</memories>'));
  // what they held back does not count, whatever the AI says, and neither does one who refuses
  answer.npc_reply = { ...TALK, told: 'face' };
  assert.equal((await say({ case: { about: ABOUT, knows: KNOWS } })).body.told, null);
  answer.npc_reply = { ...TALK, action: 'refuse', told: 'steps' };
  assert.equal((await say({ case: { about: ABOUT, knows: KNOWS } })).body.told, undefined);
});

test('no case: not a word of it, and the answer is as before', async () => {
  const r = await say();
  assert.equal(r.status, 200);
  assert.ok(!('told' in r.body));
  assert.ok(!prompt().includes('WHAT HAS HAPPENED HERE'));
  assert.equal((await say({ case: { about: '' } })).status, 400);
  assert.equal((await think('Ketil', { case: 'x' })).status, 400);
});

test('the hidden one is told to hide it, in a talk and in a thought; one who knows nothing says so', async () => {
  await say({ case: { about: ABOUT, secret: true, knows: [{ key: 'alibi', tip: 'You say that you sat with Gorm all evening.' }] } });
  assert.match(prompt(), /YOUR SECRET: it was you/);
  assert.match(prompt(), /it is a lie/);
  await think('Aud', { case: { about: ABOUT, secret: true } });
  assert.match(prompt(), /YOUR SECRET: it was you/);
  await think('Ketil', { case: { about: ABOUT } });
  assert.ok(!prompt().includes('YOUR SECRET'));
  await say({ case: { about: ABOUT, knows: [] } });
  assert.match(prompt(), /You yourself saw and heard nothing of it/);
});

test('an accusation calls a thing, and everybody at it knows what it is about', async () => {
  const r = await accuse();
  assert.equal(r.status, 200);
  await think('Ketil', { gathering: true });
  assert.match(prompt(), /accuses Aud of being of the night folk/);
  assert.match(prompt(), /the clink of iron/);
  assert.ok(!prompt().includes('for a killing'));
  await think('Aud', { gathering: true });
  assert.match(prompt(), /says before everybody that YOU are of the night folk/);
  // one thing at a time
  const again = await accuse({ accused: id('Gorm') });
  assert.deepEqual([again.status, again.body.error], [409, 'busy']);
});

test('who may be accused, and by whom', async () => {
  assert.equal((await accuse({ accused: id('Nobody') })).status, 404);
  await post('/npc/gone', { ...me, npcId: id('Gorm'), gameDay: 2 });
  assert.equal((await accuse({ accused: id('Gorm') })).status, 404);
  assert.equal((await accuse({ accused: '4242' })).status, 400);
  assert.equal((await accuse({ proofs: ['a', 'b', 'c', 'd'] })).status, 400);
  assert.equal((await accuse({ proofs: [''] })).status, 400);
  assert.equal((await accuse({ playerId: '5', sessionId: 's_4242' })).status, 403);
  assert.equal((await rows('SELECT * FROM gatherings')).length, 0);
});

test('the guilty one: everybody saw it, the one who found out is thanked, and the end of it is told', async () => {
  const gid = (await accuse()).body.id;
  assert.equal((await judged(gid)).body.verdict, 'outlawed');
  const mem = await rows('SELECT npc_id, about, mood, note FROM memories ORDER BY id');
  assert.deepEqual(mem.map((m) => [m.npc_id, m.about, m.mood]), [
    [id('Ketil'), id('Aud'), 'afraid'], [id('Ketil'), '4242', 'grateful'], [id('Gorm'), id('Aud'), 'afraid'], [id('Gorm'), '4242', 'grateful'], [id('Aud'), '4242', 'afraid'],
  ]);
  const [a] = await rows('SELECT verdict, truth, against, stood_for FROM accusations');
  assert.deepEqual(a, { verdict: 'outlawed', truth: 1, against: 1, stood_for: 1 });
  const [n] = await rows('SELECT title, text FROM happenings');
  assert.equal(n.title, 'Aud was of the night folk');
  assert.match(n.text, /^The newcomer accused Aud/);
  // told twice, it changes nothing
  assert.equal((await judged(gid)).body.again, true);
  assert.equal((await rows('SELECT id FROM memories')).length, 5);
  assert.equal((await post('/world/sentence', { ...me, gameDay: 3, id: gid, ending: 'banished' })).status, 200);
  await think('Tove');
  assert.match(prompt(), /showed what they were: one of the night folk.*They were driven out of the valley/);
});

test('a wrong verdict: no villager is told that it was wrong, and a pardon takes it back when the true one is found', async () => {
  const gid = (await accuse()).body.id;
  await judged(gid, { truth: false });
  await think('Ketil');
  assert.match(prompt(), /outlawed Aud as one of the night folk/);
  assert.ok(!prompt().includes('showed what they were'));
  await think('Aud');
  assert.match(prompt(), /outlawed you as one of the night folk/);
  const against = await rows("SELECT npc_id FROM memories WHERE about = '4242' AND mood = 'angry'");
  assert.deepEqual(against, [{ npc_id: id('Gorm') }]);
  const second = (await accuse({ accused: id('Tove'), gameDay: 4 })).body.id;
  await judged(second, { gameDay: 4 });
  const r = await post('/world/sentence', { ...me, gameDay: 4, id: second, ending: 'staked', pardon: [id('Aud'), id('Gorm')] });
  assert.deepEqual(r.body.freed, [id('Aud')]);
  assert.deepEqual((await rows('SELECT verdict FROM gatherings ORDER BY id')).map((g) => g.verdict), ['cleared', 'outlawed']);
  const [m] = await rows("SELECT mood, note FROM memories WHERE npc_id = ? ORDER BY id DESC LIMIT 1", id('Aud'));
  assert.equal(m.mood, 'betrayed');
});

test('a thing that did not believe it, one that nobody came to, and somebody else\'s world', async () => {
  const gid = (await accuse()).body.id;
  assert.equal((await judged(gid, { playerId: '5' })).status, 403);
  await judged(gid, { verdict: 'cleared' });
  await think('Tove');
  assert.match(prompt(), /the proofs did not hold/);
  const r = await post('/world/sentence', { ...me, gameDay: 3, id: gid, ending: 'staked' });
  assert.equal(r.body.again, true);
  const empty = (await accuse({ accused: id('Gorm') })).body.id;
  assert.equal((await judged(empty, { stances: {} })).body.verdict, null);
  assert.equal((await judged(9999)).status, 404);
  assert.equal((await post('/world/sentence', { ...me, gameDay: 3, id: gid, ending: 'eaten' })).status, 400);
});

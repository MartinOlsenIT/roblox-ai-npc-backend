// Murder among the villagers: one whose own memories carry the killing kind of
// hatred may kill, the law holds their hand while the thing has yet to speak, the
// thing judges a villager who killed, and an outlaw may be killed by anybody.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { feudOf, openKillings, killingToJudge, markDeadly, isOutlaw, HATE } from '../src/feuds.js';

const GAME_SECRET = 'test-game-secret';
const SCHEMA = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const step = (over = {}) => ({ do: 'work', at: 'boathouse', with: 'nobody', say: '', reply: '', about: 'nobody', deed: 'none', ...over });
const PLAIN = { thought: 'The nets are torn.', mood: 'calm', steps: [step()], pray_to: 'nobody', pray_for: 'nothing', prayer: '', hail: '', gasp: '', if_i_bump: '', if_bumped: '' };

let mf;
let db;
let calls = [];
let answer = PLAIN;

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'test-db-feuds' },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'x', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', THINK_COOLDOWN_MS: '0', KEPT_SECONDS: '0', KEEP_CHAT_MEMORY: 'true', D1_METER: 'true' },
    outboundService: async (request) => {
      const body = await request.json();
      calls.push(body);
      return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: body.tool_choice.name, input: answer }], usage: { input_tokens: 700, output_tokens: 200 } });
    },
  }));
  db = await mf.getD1Database('DB');
  const statements = SCHEMA
    .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  for (const sql of statements) await db.prepare(sql).run();
});
after(async () => { if (mf) await mf.dispose(); });

const post = async (path, body) => {
  const r = await mf.dispatchFetch('http://backend.test' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-game-secret': GAME_SECRET }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json(), read: Number(r.headers.get('x-d1-rows-read')) };
};
const rows = async (q, ...binds) => (await db.prepare(q).bind(...binds).all()).results;
const me = { sessionId: 's_4242', playerId: '4242' };
const id = (name) => `villager_${name}`;
const think = (name, scene = {}) => post('/npc/think', {
  ...me, npcId: id(name),
  scene: { place: 'well', places: ['well', 'boathouse', 'home'], people: [], gameDay: 3, hour: 12, near: true, eyes: true, acts: true, gatherings: true, feuds: true, ...scene },
});
const prompt = () => calls.at(-1).messages.at(-1).content;
const remember = (who, about, mood, importance, over = {}) => db.prepare(
  `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
   VALUES ('s_4242', ?, ?, ?, ?, ?, ?, 'I saw it myself.', 3, 1)`,
).bind(id(who), over.source || 'game', id(about), over.eventType || 'saw_deed', mood, importance).run();
const memoriesOf = (name) => rows('SELECT about, event_type, mood, importance, note FROM memories WHERE session_id = ? AND npc_id = ? ORDER BY id', me.sessionId, id(name));
// Ragna kills Tomas, who was Ketil's father, and the village knows it.
const killTomas = () => post('/npc/died', { ...me, npcId: id('Tomas'), gameDay: 3, how: 'killed', by: id('Ragna'), with: 'axe', kin: [{ id: id('Ketil'), tie: 'father' }] });
// (the rules reckon in real time: this makes what has happened so far half an hour old)
const later = async () => {
  await db.prepare('UPDATE deaths SET created_at = created_at - 1800000').run();
  await db.prepare('UPDATE gatherings SET created_at = created_at - 1800000').run();
};
const hold = async (gatheringId, present) => post('/world/gathering', { ...me, id: gatheringId, present: present.map(id), gameDay: 3 });
const goAt = (name) => { answer = { ...PLAIN, thought: 'Now.', mood: 'angry', steps: [step({ do: 'attack', at: 'nowhere', with: id(name) })] }; };

beforeEach(async () => {
  calls = [];
  answer = PLAIN;
  for (const m of SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(/g)) await db.prepare(`DELETE FROM ${m[1]}`).run();
  for (const name of ['Tomas', 'Ketil', 'Aud', 'Ragna', 'Stein']) {
    await post('/npc/register', { ...me, npcId: id(name), name, kind: 'mortal', core: { job: 'farmer', personality: 'gruff' } });
  }
});

const NOW = 10_000_000;
const living = ['a', 'b', 'c'];
const mem = (about, mood, importance, source = 'game') => ({ source, about, mood, importance });

test('the rules: only heavy wrongs the game itself saw make a killing hatred', () => {
  const of = (rows, over = {}) => feudOf({ rows, self: 'a', dead: [], past: [], living, now: NOW, ...over });
  assert.deepEqual(of([mem('b', 'angry', 10)]).deadly, ['b']);
  assert.deepEqual(of([mem('b', 'angry', 9)]).deadly, []);
  assert.deepEqual(of([mem('b', 'angry', 8), mem('b', 'betrayed', 8), mem('b', 'angry', 8)]).deadly, ['b']);
  // (a good turn weighs against it, small things never count, fear is not hatred)
  assert.deepEqual(of([mem('b', 'angry', 8), mem('b', 'angry', 8), mem('b', 'angry', 8), mem('b', 'grateful', 8)]).deadly, []);
  assert.deepEqual(of(Array.from({ length: 9 }, () => mem('b', 'angry', 6))).deadly, []);
  assert.deepEqual(of([mem('b', 'afraid', 10)]).deadly, []);
  // (never from what was said in a talk, never the newcomer or a god, never the dead, never oneself)
  assert.deepEqual(of([mem('b', 'angry', 10, 'chat')]).deadly, []);
  assert.deepEqual(of([mem('4242', 'angry', 10), mem('thor', 'angry', 10), mem('gone_one', 'angry', 10), mem('a', 'angry', 10)]).deadly, []);
});

test('the rules: the law and a fresh killing hold the hand, and an outlaw is fair game', () => {
  const hates = [mem('b', 'angry', 10)];
  const killed = { npcId: 'x', how: 'killed', killer: 'b', at: NOW - 3 * HATE.lullMs };
  const thing = (over) => ({ kind: 'thing', about: 'b', state: 'over', verdict: 'fined', at: NOW - HATE.lullMs, ...over });
  const of = (over) => feudOf({ rows: hates, self: 'a', dead: [killed], past: [], living, now: NOW, ...over });
  // b has killed and is not judged yet: the thing first
  assert.deepEqual(of({}), { deadly: [], held: { b: 'thing' } });
  assert.deepEqual(openKillings({ dead: [killed], past: [], living, now: NOW }), [{ killer: 'b', victim: 'x', at: killed.at }]);
  assert.equal(killingToJudge({ dead: [killed], past: [], living, now: NOW }).killer, 'b');
  // judged: no longer open, the hand is free (the cooling of the rage is the route's work)
  assert.deepEqual(of({ past: [thing()] }), { deadly: ['b'], held: {} });
  assert.equal(killingToJudge({ dead: [killed], past: [thing()], living, now: NOW }), null);
  // a thing that is called about them holds the hand too
  assert.deepEqual(of({ dead: [], past: [thing({ state: 'called', verdict: '' })] }).held, { b: 'thing' });
  // called and never met: not called again at once, but later
  assert.equal(killingToJudge({ dead: [killed], past: [thing({ verdict: '', at: NOW - 1000 })], living, now: NOW }), null);
  assert.equal(killingToJudge({ dead: [killed], past: [thing({ verdict: '', at: killed.at + 1 })], living, now: NOW + HATE.againMs }).killer, 'b');
  // somebody else was killed by a villager a moment ago: not now
  assert.deepEqual(of({ dead: [{ npcId: 'y', how: 'killed', killer: 'c', at: NOW - 1000 }], past: [{ kind: 'thing', about: 'c', state: 'over', verdict: 'cleared', at: NOW - 500 }] }), { deadly: [], held: { b: 'lull' } });
  // a death by a god or by old age is no such lull
  assert.deepEqual(of({ dead: [{ npcId: 'y', how: 'god', killer: 'thor', at: NOW - 1000 }, { npcId: 'z', how: 'age', killer: '', at: NOW - 1000 }] }).deadly, ['b']);
  // an old killing is let lie, a killer who is dead is not judged, and to kill an outlaw is no crime
  assert.deepEqual(openKillings({ dead: [{ ...killed, at: NOW - HATE.openMs - 1 }], past: [], living, now: NOW }), []);
  assert.deepEqual(openKillings({ dead: [{ ...killed, killer: 'gone_one' }], past: [], living, now: NOW }), []);
  const outlawed = { kind: 'thing', about: 'x', state: 'over', verdict: 'outlawed', at: killed.at - 1000 };
  assert.deepEqual(openKillings({ dead: [killed], past: [outlawed], living, now: NOW }), []);
  assert.equal(isOutlaw([outlawed], 'x'), true);
  // one who is an outlaw themselves kills nobody
  assert.deepEqual(of({ dead: [], past: [{ ...outlawed, about: 'a' }] }), { deadly: [], held: {} });
  // one step in a plan is marked, and only at one they hate that much
  const plan = [{ do: 'attack', with: 'c' }, { do: 'attack', with: 'b' }, { do: 'attack', with: 'b' }];
  assert.deepEqual(markDeadly(plan, { deadly: ['b'], held: {} }), [{ do: 'attack', with: 'c' }, { do: 'attack', with: 'b', deadly: true }, { do: 'attack', with: 'b' }]);
});

test('a killing: the burial, then the thing judges the killer, and amends cool the rage', async () => {
  assert.equal((await killTomas()).status, 200);
  assert.deepEqual((await memoriesOf('Ketil')).filter((m) => m.event_type === 'done_to_me').map((m) => [m.about, m.mood, m.importance]), [[id('Ragna'), 'angry', 10]]);
  goAt('Ragna');
  // The dead is buried first. Ketil hates Ragna enough to kill, and the law holds his hand.
  let r = await think('Ketil', { people: [id('Ragna')] });
  assert.deepEqual([r.body.gathering.kind, r.body.gathering.about], ['burial', id('Tomas')]);
  assert.match(prompt(), /You hate Ragna enough to kill, and the thing has yet to judge them for the killing/);
  assert.deepEqual(r.body.steps.map((s) => [s.do, s.with, s.deadly === true]), [['attack', id('Ragna'), false]]);
  await hold(r.body.gathering.id, ['Ketil', 'Aud', 'Stein']);

  // Then the thing is called over the killer, who is told so in other words than the rest.
  r = await think('Aud');
  assert.deepEqual([r.body.gathering.kind, r.body.gathering.about], ['thing', id('Ragna')]);
  const thing = r.body.gathering.id;
  assert.match(prompt(), /A thing has been called: the village is to meet and judge Ragna for the killing of Tomas\./);
  await think('Aud', { gathering: true });
  assert.match(prompt(), /to judge Ragna for the killing of Tomas, and you stand among the others/);
  await think('Ragna');
  assert.match(prompt(), /A thing has been called to judge YOU for the killing of Tomas/);
  await think('Ragna', { gathering: true });
  assert.match(prompt(), /You stand before the thing: the village has come together to judge YOU for the killing of Tomas/);
  r = await think('Ketil', { people: [id('Ragna')] });
  assert.equal(r.body.steps.some((s) => s.deadly), false);

  // One voice against and none for: amends. The killer keeps the verdict, and the son's rage cools into grief.
  r = await hold(thing, ['Ketil', 'Aud', 'Stein']);
  assert.deepEqual([r.body.verdict, r.body.about, r.body.against], ['fined', id('Ragna'), 1]);
  assert.match((await memoriesOf('Ragna')).at(-1).note, /told me to make amends to the kin of the dead/);
  assert.deepEqual((await memoriesOf('Ketil')).filter((m) => m.event_type === 'done_to_me').map((m) => m.mood), ['sad']);
  await later();
  r = await think('Ketil', { people: [id('Ragna')] });
  assert.equal(r.body.gathering, null);
  assert.doesNotMatch(prompt(), /enough to kill|the killing kind/);
  assert.match(prompt(), /The thing met today and found against Ragna/);
  assert.deepEqual(r.body.steps.map((s) => [s.do, s.deadly === true]), [['attack', false]]);
  await think('Ragna');
  assert.match(prompt(), /The thing found against you for the killing and told you to make amends/);
});

test('an outlaw may be killed by one who hates them, and nobody is judged for it', async () => {
  await killTomas();
  for (const who of ['Aud', 'Stein']) await remember(who, 'Ragna', 'afraid', 9);
  let r = await think('Aud');
  await hold(r.body.gathering.id, ['Ketil', 'Aud', 'Stein']);
  r = await think('Aud');
  r = await hold(r.body.gathering.id, ['Ketil', 'Aud', 'Stein']);
  assert.deepEqual([r.body.verdict, r.body.against, r.body.for], ['outlawed', 3, 0]);
  assert.match((await memoriesOf('Ragna')).at(-1).note, /it outlawed me/);
  assert.deepEqual((await memoriesOf('Ketil')).filter((m) => m.event_type === 'done_to_me').map((m) => m.mood), ['angry']);
  await think('Ragna');
  assert.match(prompt(), /The thing has outlawed you for the killing/);

  // The same game day blood was shed: not now. Later his hand is free, and the step is marked.
  goAt('Ragna');
  r = await think('Ketil', { people: [id('Ragna')] });
  assert.match(prompt(), /blood has just been shed in the village/);
  assert.equal(r.body.steps.some((s) => s.deadly), false);
  await later();
  r = await think('Ketil', { sees: [id('Ragna')] });
  assert.match(prompt(), /Your hatred of Ragna is the killing kind/);
  assert.match(prompt(), /Ragna is an outlaw: whoever kills them answers to nobody/);
  assert.match(prompt(), /attack, with: villager_Ragna/);
  assert.deepEqual(r.body.steps.map((s) => [s.do, s.with, s.deadly]), [['attack', id('Ragna'), true]]);
  // (one who does not hate her kills nobody, whatever the AI answers; nor does Ketil when she is not there, or at a gathering)
  r = await think('Stein', { people: [id('Ragna')] });
  assert.equal(r.body.steps.some((s) => s.deadly), false);
  r = await think('Ketil', { people: [id('Aud')] });
  assert.equal(r.body.steps.some((s) => s.deadly), false);

  // He kills her. She is buried, and no thing is called over him.
  const ragna = await post('/npc/died', { ...me, npcId: id('Ragna'), gameDay: 3, how: 'killed', by: id('Ketil'), with: 'spear' });
  assert.equal(ragna.status, 200);
  answer = PLAIN;
  r = await think('Aud');
  assert.deepEqual([r.body.gathering.kind, r.body.gathering.about], ['burial', id('Ragna')]);
  await hold(r.body.gathering.id, ['Aud', 'Stein']);
  r = await think('Aud');
  assert.equal(r.body.gathering, null);
});

test('a game that cannot hold it is told nothing of it, and a thought reads no more rows for it', async () => {
  await killTomas();
  await later();
  goAt('Ragna');
  let r = await think('Ketil', { people: [id('Ragna')], feuds: false });
  assert.deepEqual([r.body.gathering.kind, r.body.gathering.about], ['burial', id('Tomas')]);
  await hold(r.body.gathering.id, ['Ketil', 'Aud']);
  r = await think('Ketil', { people: [id('Ragna')], feuds: false });
  assert.equal(r.body.gathering, null);
  assert.doesNotMatch(prompt(), /enough to kill|the killing kind/);
  assert.equal(r.body.steps.some((s) => s.deadly), false);
  r = await think('Ketil', { people: [id('Ragna')] });
  assert.equal(r.body.gathering.kind, 'thing');
  // (once the thing is called, a thought with all this reads no more rows than one without: nothing new is asked of the database)
  const withFeuds = (await think('Ketil', { people: [id('Ragna')] })).read;
  const without = (await think('Ketil', { people: [id('Ragna')], feuds: false })).read;
  assert.ok(withFeuds <= without + 1, `${withFeuds} rows with feuds, ${without} without`);
  assert.equal((await think('Ketil', { feuds: 'yes' })).status, 400);
});

test('a killing that is seen is told with its means: an axe, a blade, a smith\'s hammer', async () => {
  const seen = (how) => think('Aud', { sights: [{ what: 'saw_deed', who: id('Ragna'), deed: 'kill', whom: id('Tomas'), how }] });
  assert.equal((await seen('axe')).status, 200);
  assert.match(prompt(), /Ragna killed Tomas with an axe/);
  await seen('sledge');
  assert.match(prompt(), /Ragna killed Tomas with a smith's hammer/);
  await seen('blade');
  assert.match(prompt(), /Ragna killed Tomas with a blade/);
});

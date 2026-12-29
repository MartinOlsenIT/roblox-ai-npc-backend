// The village builds and has children, end to end: the game sends its own wishes and facts, a villager is asked as
// themselves, and only what fits comes back. The real Worker, a real local database, a fake Claude.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { validateWork, validateChild, validateGrown, validateState, sanitizeWork, sanitizeChild, sanitizeGrown, workContent, childContent, grownContent, VILLAGE } from '../src/village.js';

const GAME_SECRET = 'test-game-secret';
const USAGE = { input_tokens: 3000, output_tokens: 150 };

let mf;
let db;
let calls;
let answer;        // what Claude answers; null: it is away; {stop}: it stops early

const fake = async (request) => {
  const body = await request.json();
  calls.push(body);
  if (!answer) return new Response('{"error":"boom"}', { status: 500 });
  if (answer.stop) return Response.json({ stop_reason: answer.stop, content: [{ type: 'text', text: 'No.' }], usage: USAGE });
  return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: body.tool_choice.name, input: answer }], usage: USAGE });
};

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'village' },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'a', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', KEPT_SECONDS: '0', THINK_COOLDOWN_MS: '0', CONTENT_RATING: 'restricted', D1_METER: 'true' },
    outboundService: fake,
  }));
  db = await mf.getD1Database('DB');
  const sql = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8')
    .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  for (const s of sql) await db.prepare(s).run();
});
after(async () => { await mf.dispose(); });

const post = async (path, body) => {
  const r = await mf.dispatchFetch('http://backend.test' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-game-secret': GAME_SECRET }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json(), read: Number(r.headers.get('x-d1-rows-read')), written: Number(r.headers.get('x-d1-rows-written')) };
};
const rows = async (q, ...binds) => (await db.prepare(q).bind(...binds).all()).results;

const me = { sessionId: 's_4242', playerId: '4242' };
const TEMPERS = ['nervous and quick to startle', 'gruff but fair', 'cheerful despite the dark', 'quiet and watchful'];
const TRADES = ['farmer', 'fisher', 'smith', 'weaver'];
const SIGNE = { npcId: 'villager_Signe', name: 'Signe', job: 'net maker', personality: 'cheerful despite the dark', faith: 'Njord and Freyja' };
const TRYGVE = { npcId: 'villager_Trygve', name: 'Trygve', job: 'farmhand', personality: 'quiet and watchful', faith: 'Thor' };
const WISHES = [
  { key: 'holy:thor:1', kind: 'shrine', god: 'thor', deed: 'Thor stood here and the sky answered him.', why: 'marked_ground', where: 'east of the village' },
  { key: 'house:Signe_Trygve', kind: 'house', why: 'newly_wed', where: 'by the west gate', who: ['Signe', 'Trygve'] },
  { key: 'stalls:1', kind: 'stalls', why: 'trade', where: 'by the square' },
];
const work = (over = {}) => ({ ...me, gameDay: 4, wishes: WISHES, builders: ['villager_Ketil', 'villager_Solveig'], ...over });
const child = (over = {}) => ({ ...me, gameDay: 6, mother: SIGNE, father: TRYGVE, sex: 'girl', taken: ['Signe', 'Trygve', 'Ketil', 'Astrid'], siblings: [], tempers: TEMPERS, ...over });
const grown = (over = {}) => ({
  ...me, gameDay: 13, npcId: 'villager_Dagny_k3', mother: SIGNE, father: TRYGVE, trades: TRADES, tempers: TEMPERS,
  child: { name: 'Dagny', sex: 'girl', temper: 'cheerful despite the dark', nature: 'Laughs like her mother.', likes: 'the smell of tar', fears: 'the well after dark', seen: ['a shrine to Thor was raised', 'a brother was born'] },
  ...over,
});

beforeEach(async () => {
  calls = [];
  answer = null;
  for (const t of ['sessions', 'npcs', 'rate_limits', 'security_log', 'spend', 'village', 'kept']) await db.prepare(`DELETE FROM ${t}`).run();
  for (const [name, job] of [['Ketil', 'woodcutter'], ['Solveig', 'smith'], ['Signe', 'net maker'], ['Trygve', 'farmhand']]) {
    await post('/npc/register', { ...me, npcId: `villager_${name}`, name, kind: 'mortal', core: { job, building: name === 'Ketil' ? 'You are one of the village builders.' : undefined } });
  }
});

test('what the game may send: its own keys and names, nothing loose', () => {
  assert.equal(validateWork(work()).ok, true);
  assert.equal(validateWork(work({ wishes: [] })).ok, false);
  assert.equal(validateWork(work({ wishes: [{ ...WISHES[0], kind: 'castle' }] })).ok, false);
  assert.equal(validateWork(work({ wishes: [{ ...WISHES[0], key: 'a b' }] })).ok, false);
  assert.equal(validateWork(work({ wishes: [WISHES[0], WISHES[0]] })).ok, false, 'the same key twice');
  assert.equal(validateWork(work({ wishes: [{ ...WISHES[1], who: ['<b>'] }] })).ok, false);
  assert.equal(validateWork(work({ builders: ['not an id'] })).ok, false);
  assert.equal(validateChild(child()).ok, true);
  assert.equal(validateChild(child({ sex: 'either' })).ok, false);
  assert.equal(validateChild(child({ mother: { ...SIGNE, npcId: 'x y' } })).ok, false);
  assert.equal(validateChild(child({ tempers: [] })).ok, false);
  assert.equal(validateGrown(grown()).ok, true);
  assert.equal(validateGrown(grown({ trades: [] })).ok, false);
  assert.equal(validateGrown(grown({ child: { name: 'Dagny', sex: 'girl', seen: ['x'.repeat(81)] } })).ok, false);
  // (tags in the game's own short words are taken out before anybody reads them)
  assert.equal(validateChild(child({ mother: { ...SIGNE, job: 'net <maker>' } })).value.mother.job, 'net maker');
});

test('the builders are told the wishes in plain words, and no player id', () => {
  const v = validateWork(work()).value;
  const content = workContent(v);
  assert.match(content, /\[holy:thor:1\] a shrine to Thor on the ground the god marked, east of the village\. What was seen there: "Thor stood here/);
  assert.match(content, /\[house:Signe_Trygve\] a new house for Signe and Trygve, by the west gate: they are newly wed/);
  assert.match(content, /\[stalls:1\] market stalls, by the square: traders have nowhere/);
  assert.doesNotMatch(content, /4242/);
  const over = workContent(validateWork(work({ wishes: [{ key: 'holy:thor:2', kind: 'temple', god: 'thor', from: 'shrine', where: 'east of the village' }] })).value);
  assert.match(over, /a temple to Thor where the shrine to Thor already stands/);
});

test('a work is chosen by the first builder, and only a wish of the game comes back', async () => {
  answer = { key: 'holy:thor:1', name: "Thor's  Stone!", carved: 'Here the "Thunderer" stood. <b>We saw it.</b>', said: 'We raise a stone where he stood.' };
  const r = await post('/village/work', work());
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { key: 'holy:thor:1', name: "Thor's Stone", carved: "Here the 'Thunderer' stood. bWe saw it./b", said: 'We raise a stone where he stood.', by: 'villager_Ketil' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool_choice.name, 'village_work');
  assert.deepEqual(calls[0].tools.map((t) => t.name), ['village_work']);
  assert.deepEqual(calls[0].tools[0].input_schema.properties.key.enum, ['holy:thor:1', 'house:Signe_Trygve', 'stalls:1']);
  assert.match(calls[0].system.map ? calls[0].system.map((b) => b.text).join('\n') : String(calls[0].system), /Ketil/);
  assert.doesNotMatch(JSON.stringify(calls[0]), /4242/, 'the player id never goes to the AI');
  const spend = await rows("SELECT purpose, calls FROM spend WHERE purpose = 'village'");
  assert.deepEqual(spend, [{ purpose: 'village', calls: 1 }]);

  // a house has no name and nothing carved, whatever the AI says
  answer = { key: 'house:Signe_Trygve', name: 'The Love Nest', carved: 'S + T', said: 'A roof for the young ones.' };
  const h = await post('/village/work', work());
  assert.deepEqual(h.body, { key: 'house:Signe_Trygve', name: '', carved: '', said: 'A roof for the young ones.', by: 'villager_Ketil' });

  // a key the game did not send is no answer
  assert.equal(sanitizeWork({ key: 'castle:1', name: 'x', carved: '', said: '' }, validateWork(work()).value.wishes), null);
});

test('the second builder answers when the first is not known, and nobody known is a plain no', async () => {
  answer = { key: 'stalls:1', name: '', carved: '', said: 'Posts first.' };
  const r = await post('/village/work', work({ builders: ['villager_Nobody', 'villager_Solveig'] }));
  assert.equal(r.status, 200);
  assert.equal(r.body.by, 'villager_Solveig');
  assert.equal((await post('/village/work', work({ builders: ['villager_Nobody'] }))).status, 404);
  assert.equal((await post('/village/work', work({ builders: [] }))).status, 404);
});

test('a child is named by its mother, with a temper from the game list', async () => {
  answer = { name: 'dagny', temper: 'cheerful despite the dark', nature: 'She laughs like her mother and says as little as her father.',
    sayings: ['Father let me hold the big knife. Do not tell.', 'I can whistle. Listen!', 'Are you the one they talk about?', 'A fourth one.'], likes: 'the smell of tar and nets', fears: 'the well after dark' };
  const r = await post('/village/child', child());
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    name: 'Dagny', temper: 'cheerful despite the dark', nature: 'She laughs like her mother and says as little as her father.',
    sayings: ['Father let me hold the big knife. Do not tell.', 'I can whistle. Listen!', 'Are you the one they talk about?'],
    likes: 'the smell of tar and nets', fears: 'the well after dark', by: 'villager_Signe',
  });
  const said = calls[0].messages[0].content;
  assert.match(said, /Your child is born today: a girl\. You bore it/);
  assert.match(said, /The father is Trygve, farmhand \(quiet and watchful\)/);
  assert.match(said, /Signe, Trygve, Ketil, Astrid/);
  assert.deepEqual(calls[0].tools[0].input_schema.properties.temper.enum, TEMPERS);
  assert.doesNotMatch(JSON.stringify(calls[0]), /4242/);

  // a name that is taken, a temper of the AI's own: left empty, and the game uses its own
  const v = validateChild(child()).value;
  assert.deepEqual(sanitizeChild({ name: 'ASTRID', temper: 'wild', nature: '', sayings: 'no', likes: '', fears: '' }, v), { name: '', temper: '', nature: '', sayings: [], likes: '', fears: '' });
  assert.equal(sanitizeChild({ name: 'Two Words', temper: TEMPERS[0] }, v).name, '');
  // the father answers when the mother is not known
  await db.prepare("DELETE FROM npcs WHERE npc_id = 'villager_Signe'").run();
  const f = await post('/village/child', child());
  assert.equal(f.body.by, 'villager_Trygve');
  assert.match(calls.at(-1).messages[0].content, /Signe bore it.*\nThe mother is Signe, net maker/);
});

test('one who is grown gets a trade from the game list and two lines of their own', async () => {
  answer = { role: 'fisher', trade: 'Net Maker', temper: 'cheerful despite the dark', faith: 'Njord and Freyja, as her mother has it', own: 'She learned the nets at her mother\'s knee. She whistles while she ties them.' };
  const r = await post('/village/grown', grown());
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { role: 'fisher', trade: 'net maker', temper: 'cheerful despite the dark', faith: 'Njord and Freyja, as her mother has it',
    own: "She learned the nets at her mother's knee. She whistles while she ties them.", by: 'villager_Signe' });
  const said = calls[0].messages[0].content;
  assert.match(said, /Dagny, your daughter with Trygve, is grown today/);
  assert.match(said, /a shrine to Thor was raised; a brother was born/);
  assert.deepEqual(sanitizeGrown({ role: 'king', trade: 'k1ng', temper: 'x', faith: '', own: '' }, validateGrown(grown()).value), { role: '', trade: '', temper: '', faith: '', own: '' });
  assert.match(grownContent({ ...validateGrown(grown()).value, asMother: false }), /your daughter with Signe/);
  assert.match(childContent({ ...validateChild(child({ siblings: ['Dagny'] })).value, asMother: true }), /brothers and sisters: Dagny/);
});

test('when the AI is away, stops early or may not be asked, the game gets a plain no and builds by itself', async () => {
  answer = null;
  assert.equal((await post('/village/work', work())).status, 502);
  answer = { stop: 'refusal' };
  assert.equal((await post('/village/child', child())).status, 502);
  // another player's world
  answer = { key: 'stalls:1', name: '', carved: '', said: '' };
  const other = await post('/village/work', work({ playerId: '999' }));
  assert.equal(other.status, 403);
  assert.equal((await rows("SELECT kind FROM security_log WHERE kind = 'wrong_session'")).length, 1);
  // the month's money is spent
  await db.prepare("INSERT INTO spend (day, purpose, calls, micro_usd) VALUES (?, 'think', 1, ?)").bind(new Date().toISOString().slice(0, 10), 999e6).run();
  const before = calls.length;
  assert.equal((await post('/village/grown', grown())).status, 503);
  assert.equal(calls.length, before, 'Claude is not called');
});

test('a player has a day\'s allowance of each asking', async () => {
  answer = { key: 'stalls:1', name: '', carved: '', said: '' };
  for (let i = 0; i < VILLAGE.daily.work; i++) assert.equal((await post('/village/work', work())).status, 200);
  assert.equal((await post('/village/work', work())).status, 429);
  // (the other askings have their own)
  answer = { name: 'Dagny', temper: TEMPERS[0], nature: '', sayings: [], likes: '', fears: '' };
  assert.equal((await post('/village/child', child())).status, 200);
});

const STATE = {
  works: { part: 'works', day: 9, works: [
    { id: 'w1', kind: 'shrine', god: 'thor', name: "Thor's Stone", carved: 'Here he stood.', where: 'east of the village', begun: 4, done: 6, part: 100 },
    { id: 'w2', kind: 'house', name: "Signe and Trygve's house", where: 'by the west gate', begun: 7, part: 40, making: 'the walls', need: 'timber', have: 2, of: 5 },
  ] },
  kin: { part: 'kin', day: 9,
    pairs: [{ woman: 'Signe', man: 'Trygve', state: 'wed', since: 5, due: 10 }, { woman: 'Helga', man: 'Ketil', state: 'wed', since: 0, canon: true }],
    young: [{ name: 'Dagny', sex: 'f', mother: 'Signe', father: 'Trygve', born: 6, stage: 'child', temper: 'cheerful despite the dark', nature: 'Laughs <i>a lot</i>.', sayings: ['I can whistle.'], ai: true }] },
  grown: { part: 'grown', day: 9, grown: [{ name: 'Arne', sex: 'm', mother: 'Helga', father: 'Ketil', born: 1, grown: 8, trade: 'woodcutter', temper: 'gruff but fair', about: 'He fells what his father points at.', npcId: 'villager_Arne_k1' }] },
};

test('the state of the village is kept part by part, in the shape the owner\'s page reads', async () => {
  for (const part of Object.values(STATE)) {
    const r = await post('/village/state', { ...me, gameDay: 9, ...part });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.read <= 2 && r.written <= 2, `a state costs next to nothing: read ${r.read}, written ${r.written}`);
  }
  const kept = Object.fromEntries((await rows('SELECT part, game_day, state FROM village WHERE session_id = ?', me.sessionId)).map((r) => [r.part, JSON.parse(r.state)]));
  assert.deepEqual(Object.keys(kept).sort(), ['grown', 'kin', 'works']);
  assert.deepEqual(kept.works.works[1], { kind: 'house', god: null, name: "Signe and Trygve's house", carved: '', where: 'by the west gate', begun: 7, done: null, part: 40, making: 'the walls', need: 'timber', have: 2, of: 5 });
  assert.equal(kept.kin.young[0].nature, 'Laughs ia lot/i.');
  assert.equal(kept.kin.pairs[1].canon, true);
  assert.equal(kept.grown.grown[0].npcId, 'villager_Arne_k1');
  // sent again: the row is written over, not added
  await post('/village/state', { ...me, gameDay: 10, ...STATE.works, works: [STATE.works.works[0]] });
  const again = await rows("SELECT game_day, state FROM village WHERE session_id = ? AND part = 'works'", me.sessionId);
  assert.equal(again.length, 1);
  assert.equal(again[0].game_day, 10);
  assert.equal(JSON.parse(again[0].state).works.length, 1);
  assert.equal(calls.length, 0, 'no AI in this');

  assert.equal(validateState({ ...me, gameDay: 1, day: 1, part: 'everything' }).ok, false);
  assert.equal(validateState({ ...me, gameDay: 1, day: 1, part: 'works', works: [{ kind: 'castle' }] }).ok, false);
  assert.equal(validateState({ ...me, gameDay: 1, day: 1, part: 'kin', pairs: [], young: new Array(VILLAGE.young + 1).fill({ name: 'A' }) }).ok, false);
  assert.equal((await post('/village/state', { ...me, playerId: '999', gameDay: 9, ...STATE.works })).status, 403);
  assert.equal((await post('/village/state', { sessionId: 's_777', playerId: '777', gameDay: 9, ...STATE.works })).status, 404);
});

test('what an asking costs the database does not grow with the world', async () => {
  // a world that has been lived in: many villagers, many memories
  const now = Date.now();
  const many = [];
  for (let i = 0; i < 60; i++) many.push(db.prepare('INSERT INTO npcs (session_id, npc_id, name, kind, core, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(me.sessionId, `villager_X${i}`, `X${i}`, 'mortal', '{}', now));
  for (let i = 0; i < 400; i++) many.push(db.prepare("INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES (?, ?, 'game', '4242', 'saw_deed', 'calm', 3, '', 2, ?)").bind(me.sessionId, `villager_X${i % 60}`, now));
  await db.batch(many);
  answer = { key: 'stalls:1', name: '', carved: '', said: '' };
  const w = await post('/village/work', work());
  assert.equal(w.status, 200);
  assert.ok(w.read <= 12, `choosing a work read ${w.read} rows`);
  assert.ok(w.written <= 6, `choosing a work wrote ${w.written} rows`);
  answer = { name: 'Dagny', temper: TEMPERS[0], nature: '', sayings: [], likes: '', fears: '' };
  const c = await post('/village/child', child());
  assert.ok(c.read <= 12 && c.written <= 6, `a child: read ${c.read}, written ${c.written}`);
  answer = { role: 'fisher', trade: 'fisher', temper: TEMPERS[0], faith: '', own: '' };
  const g = await post('/village/grown', grown());
  assert.ok(g.read <= 12 && g.written <= 6, `one grown: read ${g.read}, written ${g.written}`);
});

test('a world that has ended takes no more, and a deleted save takes the village with it', async () => {
  await post('/village/state', { ...me, gameDay: 9, ...STATE.works });
  await post('/session/end', me);
  assert.equal((await rows('SELECT part FROM village WHERE session_id = ?', me.sessionId)).length, 1, "the game's own count is kept when the player leaves");
  assert.equal((await post('/village/state', { ...me, gameDay: 9, ...STATE.kin })).status, 409);
  answer = { key: 'stalls:1', name: '', carved: '', said: '' };
  assert.equal((await post('/village/work', work())).status, 409);
  const gone = await post('/session/forget', me);
  assert.equal(gone.status, 200);
  assert.equal((await rows('SELECT part FROM village WHERE session_id = ?', me.sessionId)).length, 0);
});

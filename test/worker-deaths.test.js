// Death: the game says once that somebody is dead. Their own memories and thoughts
// go, what the others remember of them stays, and their kin and those who knew them
// well remember the death. A childe keeps a little of a sire.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { validateDiedRequest, validateRaisedRequest, causeWords, DEATH, HELD } from '../src/deaths.js';
import { deadWords } from '../src/news.js';

const GAME_SECRET = 'test-game-secret';
const SCHEMA = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const PLAIN = { thought: 'The nets are torn.', mood: 'calm', steps: [{ do: 'work', at: 'boathouse', with: 'nobody', say: '', reply: '', about: 'nobody' }], pray_to: 'nobody', pray_for: 'nothing', prayer: '' };

let mf;
let db;
let calls = [];

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'test-db-deaths' },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'x', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', THINK_COOLDOWN_MS: '0', KEPT_SECONDS: '0', KEEP_CHAT_MEMORY: 'true', D1_METER: 'true' },
    outboundService: async (request) => {
      const body = await request.json();
      calls.push(body);
      return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: body.tool_choice.name, input: PLAIN }], usage: { input_tokens: 700, output_tokens: 200 } });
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
  return { status: r.status, body: await r.json(), read: Number(r.headers.get('x-d1-rows-read')), written: Number(r.headers.get('x-d1-rows-written')) };
};
const rows = async (q, ...binds) => (await db.prepare(q).bind(...binds).all()).results;
const one = async (q, ...binds) => db.prepare(q).bind(...binds).first();

const me = { sessionId: 's_4242', playerId: '4242' };
const id = (name) => `villager_${name}`;
const register = (name, kind = 'mortal', who = me) => post('/npc/register', { ...who, npcId: id(name), name, kind, core: { job: 'net mender', personality: 'gruff but kind' } });
const remember = (npc, about, over = {}) => db.prepare(
  `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
).bind(over.sessionId || me.sessionId, id(npc), over.source || 'game', about, over.eventType || 'helped_by', over.mood || 'grateful', over.importance || 6, over.note || '', over.gameDay || 3, Date.now()).run();
const memoriesOf = (name) => rows('SELECT about, event_type, mood, importance, note, source, game_day FROM memories WHERE session_id = ? AND npc_id = ? ORDER BY id', me.sessionId, id(name));
const died = (name, over = {}) => post('/npc/died', { ...me, npcId: id(name), gameDay: 12, how: 'age', ...over });

// One row of somebody's in a table, whatever its columns are.
async function plant(table, column, value, sessionId = me.sessionId) {
  const columns = (await db.prepare(`PRAGMA table_info(${table})`).all()).results.filter((c) => !(c.name === 'id' && c.pk));
  const values = columns.map((c) => (c.name === 'session_id' ? sessionId : c.name === column ? value : c.name === 'created_at' ? Date.now() : /INT/i.test(c.type) ? 7 : c.name === 'god' ? 'thor' : `x_${c.name}`));
  await db.prepare(`INSERT INTO ${table} (${columns.map((c) => c.name).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).bind(...values).run();
}
const OWN = [
  ['memories', 'npc_id'], ['minds', 'npc_id'], ['beliefs', 'npc_id'], ['nights', 'npc_id'], ['regards', 'npc_id'], ['faith', 'npc_id'],
  ['prayers', 'npc_id'], ['prayer_counts', 'npc_id'], ['talks', 'npc_id'], ['turns', 'npc_id'], ['errands', 'npc_id'], ['tellings', 'speaker'], ['tellings', 'listener'],
];

beforeEach(async () => {
  calls = [];
  for (const m of SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(/g)) await db.prepare(`DELETE FROM ${m[1]}`).run();
  for (const name of ['Tomas', 'Ketil', 'Aud', 'Ragna', 'Stein']) await register(name);
});

test('what the game may send: keys and ids, nothing loose', () => {
  const ok = { ...me, npcId: 'villager_Tomas', gameDay: 12, how: 'age' };
  assert.equal(validateDiedRequest(ok).ok, true);
  assert.deepEqual(validateDiedRequest(ok).value, { ...ok, by: '', age: null, thing: '', kin: [], knew: [], hold: false, final: false });
  for (const bad of [
    null, { ...ok, how: 'boredom' }, { ...ok, how: undefined }, { ...ok, gameDay: -1 }, { ...ok, npcId: 'no spaces' }, { ...ok, by: 'villager_Tomas' }, { ...ok, by: 'a b' },
    { ...ok, age: -1 }, { ...ok, age: 1.5 }, { ...ok, with: 7 }, { ...ok, kin: 'Ketil' }, { ...ok, kin: [{ id: 'villager_Ketil', tie: 'friend' }] }, { ...ok, kin: [{ id: 'a b', tie: 'son' }] },
    { ...ok, kin: Array.from({ length: DEATH.kin + 1 }, (_, i) => ({ id: `v_${i}`, tie: 'kin' })) }, { ...ok, knew: ['a b'] }, { ...ok, knew: Array.from({ length: DEATH.knew + 1 }, (_, i) => `v_${i}`) },
  ]) assert.equal(validateDiedRequest(bad).ok, false, JSON.stringify(bad));
  // The dead one mourns nobody, nobody is named twice, and kin are not "one I knew" as well.
  const v = validateDiedRequest({ ...ok, with: '  Bearded <b>Axe ', kin: [{ id: 'villager_Ketil', tie: 'son' }, { id: 'villager_Ketil', tie: 'kin' }, { id: 'villager_Tomas', tie: 'kin' }], knew: ['villager_Aud', 'villager_Aud', 'villager_Ketil', 'villager_Tomas'] }).value;
  assert.deepEqual(v.kin, [{ id: 'villager_Ketil', tie: 'son' }]);
  assert.deepEqual(v.knew, ['villager_Aud']);
  assert.equal(v.thing, 'bearded baxe');
});

test('how a death is told', () => {
  assert.equal(causeWords({ how: 'age', age: 74 }), 'Old age, after 74 winters.');
  assert.equal(causeWords({ how: 'age' }), 'Old age.');
  assert.equal(causeWords({ how: 'killed', thing: 'axe' }, 'Ragna'), 'Killed by Ragna with an axe.');
  assert.equal(causeWords({ how: 'killed', thing: 'spear' }), 'Killed with a spear, and nobody saw who did it.');
  assert.equal(causeWords({ how: 'god' }, 'Thor'), 'Struck down by Thor.');
  assert.equal(causeWords({ how: 'blood' }), 'Found white and empty, without a drop of blood.');
  assert.equal(causeWords({ how: 'stake' }, 'the newcomer'), 'A stake through the heart, by the hand of the newcomer.');
  for (const how of DEATH.hows) assert.ok(causeWords({ how }).length > 3, how);
  assert.equal(deadWords(null), ' (dead and buried)');
  assert.equal(deadWords({ day: 12, how: 'age' }), ' (dead since day 12: old age)');
  assert.equal(deadWords({ day: 12, how: 'unknown' }), ' (dead since day 12)');
});

test('the dead one\'s own memories and thoughts go, and what others remember of them stays', async () => {
  for (const [table, column] of OWN) {
    await plant(table, column, id('Tomas'));
    await plant(table, column, id('Ketil'));
  }
  const prayer = await one('SELECT id FROM prayers WHERE npc_id = ?', id('Tomas'));
  const ketilsPrayer = await one('SELECT id FROM prayers WHERE npc_id = ?', id('Ketil'));
  await db.prepare('INSERT INTO prayer_echoes (prayer_id, session_id, mood, thought, created_at) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)')
    .bind(prayer.id, me.sessionId, 'calm', 'He heard.', 1, ketilsPrayer.id, me.sessionId, 'calm', 'He heard me too.', 1).run();
  await remember('Tomas', id('Ketil'), { note: 'He mended my roof.' });
  await remember('Tomas', '4242', { note: 'The newcomer asked about the mountain.', source: 'chat' });
  await remember('Ketil', id('Tomas'), { note: 'My father taught me the nets.', importance: 8 });
  await db.prepare("INSERT INTO beliefs (session_id, npc_id, about, mood, line, game_day, updated_at) VALUES (?, ?, ?, 'loyal', 'Tomas is a good man.', 3, 1)").bind(me.sessionId, id('Aud'), id('Tomas')).run()
    .catch(async () => plant('beliefs', 'about', id('Tomas')));
  // The same villager in somebody else's world is somebody else.
  await register('Tomas', 'mortal', { sessionId: 's_77', playerId: '77' });
  await remember('Tomas', id('Ketil'), { sessionId: 's_77', note: 'Another world.' });

  const r = await died('Tomas', { age: 74, kin: [{ id: id('Ketil'), tie: 'father' }], knew: [id('Aud')] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, new: true, forgot: 3, mourners: 2, heirs: 0 });

  for (const [table, column] of OWN) {
    assert.equal((await one(`SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ? AND ${column} = ?`, me.sessionId, id('Tomas'))).n, 0, `${table}.${column}`);
    assert.ok((await one(`SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ? AND ${column} = ?`, me.sessionId, id('Ketil'))).n >= 1, `${table}.${column} of the living`);
  }
  assert.deepEqual(await rows('SELECT prayer_id FROM prayer_echoes'), [{ prayer_id: ketilsPrayer.id }]);
  // Their name, what others remember and hold true of them, and the other world.
  assert.equal((await one('SELECT COUNT(*) AS n FROM npcs WHERE session_id = ? AND npc_id = ?', me.sessionId, id('Tomas'))).n, 1);
  assert.equal((await one('SELECT COUNT(*) AS n FROM memories WHERE session_id = ? AND about = ? AND note = ?', me.sessionId, id('Tomas'), 'My father taught me the nets.')).n, 1);
  assert.ok((await one('SELECT COUNT(*) AS n FROM beliefs WHERE session_id = ? AND about = ?', me.sessionId, id('Tomas'))).n >= 1);
  assert.equal((await one("SELECT COUNT(*) AS n FROM memories WHERE session_id = 's_77'")).n, 1);
  assert.equal((await one("SELECT COUNT(*) AS n FROM gone WHERE session_id = 's_77'")).n, 0);

  // The mark for the others, and the one row that says how it went.
  assert.deepEqual(await rows('SELECT npc_id, game_day FROM gone WHERE session_id = ?', me.sessionId), [{ npc_id: id('Tomas'), game_day: 12 }]);
  const row = await one('SELECT name, game_day, how, killer, thing, age, kind, forgot, mourners, heirs FROM deaths WHERE session_id = ? AND npc_id = ?', me.sessionId, id('Tomas'));
  assert.deepEqual(row, { name: 'Tomas', game_day: 12, how: 'age', killer: '', thing: '', age: 74, kind: 'mortal', forgot: 3, mourners: 2, heirs: 0 });

  // Kin and those who knew them remember it, each once.
  const ketil = (await memoriesOf('Ketil')).filter((m) => m.event_type === 'kin_died');
  assert.deepEqual(ketil, [{ about: id('Tomas'), event_type: 'kin_died', mood: 'sad', importance: 10, note: 'My father. Old age, after 74 winters.', source: 'game', game_day: 12 }]);
  const aud = await memoriesOf('Aud');
  assert.deepEqual(aud, [{ about: id('Tomas'), event_type: 'knew_died', mood: 'sad', importance: 7, note: 'One I knew well. Old age, after 74 winters.', source: 'game', game_day: 12 }]);

  // Said again (the game asks twice after a failed try): nothing happens twice.
  const again = await died('Tomas', { age: 74, kin: [{ id: id('Ketil'), tie: 'father' }], knew: [id('Aud')] });
  assert.deepEqual(again.body, { ok: true, new: false });
  assert.equal((await memoriesOf('Aud')).length, 1);
  assert.equal((await memoriesOf('Ketil')).filter((m) => m.event_type === 'kin_died').length, 1);
});

test('two reports at once write the mourning once', async () => {
  const body = { kin: [{ id: id('Ketil'), tie: 'brother' }], knew: [id('Aud'), id('Stein')] };
  const both = await Promise.all([died('Tomas', body), died('Tomas', body)]);
  assert.deepEqual(both.map((r) => r.body.new).sort(), [false, true]);
  assert.equal((await one("SELECT COUNT(*) AS n FROM memories WHERE session_id = ? AND event_type IN ('kin_died', 'knew_died')", me.sessionId)).n, 3);
});

test('a killing: the kin remember who did it, and the one who did it does not mourn', async () => {
  await post('/npc/gone', { ...me, npcId: id('Stein'), gameDay: 9 });
  const r = await died('Tomas', {
    how: 'killed', by: id('Ragna'), with: 'axe',
    kin: [{ id: id('Ketil'), tie: 'father' }, { id: id('Ragna'), tie: 'husband' }, { id: id('Stein'), tie: 'brother' }, { id: 'villager_Nobody', tie: 'kin' }],
    knew: [id('Aud')],
  });
  assert.deepEqual(r.body, { ok: true, new: true, forgot: 0, mourners: 2, heirs: 0 });
  assert.deepEqual((await memoriesOf('Ketil')).map((m) => [m.about, m.event_type, m.mood, m.importance, m.note]), [
    [id('Tomas'), 'kin_died', 'sad', 10, 'My father. Killed by Ragna with an axe.'],
    [id('Ragna'), 'done_to_me', 'angry', 10, 'Ragna killed my father, Tomas.'],
  ]);
  assert.deepEqual((await memoriesOf('Aud')).map((m) => m.note), ['One I knew well. Killed by Ragna with an axe.']);
  assert.deepEqual(await memoriesOf('Ragna'), []);
  assert.deepEqual(await memoriesOf('Stein'), []);
  assert.equal((await one('SELECT killer, thing FROM deaths WHERE npc_id = ?', id('Tomas'))).killer, id('Ragna'));
});

test('killed by the newcomer or by a god: the name the village uses, never a Roblox id', async () => {
  await died('Tomas', { how: 'killed', by: '4242', kin: [{ id: id('Ketil'), tie: 'father' }] });
  await died('Aud', { how: 'god', by: 'thor', kin: [{ id: id('Ketil'), tie: 'wife' }] });
  await died('Stein', { how: 'blood', knew: [id('Ketil')] });
  const notes = (await memoriesOf('Ketil')).map((m) => [m.about, m.note]);
  assert.deepEqual(notes, [
    [id('Tomas'), 'My father. Killed by the newcomer.'], ['4242', 'The newcomer killed my father, Tomas.'],
    [id('Aud'), 'My wife. Struck down by Thor.'], ['thor', 'Thor killed my wife, Aud.'],
    [id('Stein'), 'One I knew well. Found white and empty, without a drop of blood.'],
  ]);
  assert.ok(notes.every(([, note]) => !note.includes('4242')));
});

test('the others are told who is dead and how, and one who mourns remembers it in a thought', async () => {
  await died('Tomas', { age: 74, kin: [{ id: id('Ketil'), tie: 'father' }] });
  await post('/npc/gone', { ...me, npcId: id('Stein'), gameDay: 9 });
  const r = await post('/npc/think', { ...me, npcId: id('Ketil'), scene: { place: 'well', places: ['well', 'boathouse'], people: [], gameDay: 12, hour: 22, near: true } });
  assert.equal(r.status, 200);
  const prompt = calls.at(-1).messages.at(-1).content;
  assert.match(prompt, /- Tomas: net mender \(dead since day 12: old age\)/);
  assert.match(prompt, /- Stein: net mender \(dead and buried\)/);
  assert.match(prompt, /- Aud: net mender\n/);
  assert.match(prompt, /day 12 \(felt sad, importance 10\): Tomas is dead\. My father\. Old age, after 74 winters\./);
  // Burying them afterwards changes nothing, and somebody new with the name is among the living.
  assert.deepEqual((await post('/npc/gone', { ...me, npcId: id('Tomas'), gameDay: 13 })).body, { ok: true, new: false });
  await register('Tomas');
  assert.equal((await one('SELECT COUNT(*) AS n FROM deaths WHERE session_id = ?', me.sessionId)).n, 0);
  assert.equal((await one('SELECT COUNT(*) AS n FROM gone WHERE session_id = ? AND npc_id = ?', me.sessionId, id('Tomas'))).n, 0);
});

test('one of the night folk ends: the childe keeps a few of the sire\'s heaviest memories, the rest goes', async () => {
  await register('Varney', 'vampire');
  await register('Yrsa', 'vampire');
  await register('Lucian', 'vampire');
  await remember('Varney', id('Ragna'), { eventType: 'fed_on_by', mood: 'afraid', importance: 3, note: 'A small thing.' });
  await remember('Varney', '4242', { eventType: 'talked_with', mood: 'suspicious', importance: 9, note: 'They asked who the First is.', source: 'chat' });
  await remember('Varney', id('Ketil'), { eventType: 'threatened_by', mood: 'angry', importance: 8, note: 'He came with fire.' });
  await remember('Varney', 'odin', { eventType: 'saw_god', mood: 'afraid', importance: 6 });
  await remember('Varney', id('Aud'), { eventType: 'helped_by', mood: 'grateful', importance: 5, note: 'She hid me.' });

  const r = await died('Varney', { how: 'sun', age: 310, kin: [{ id: id('Yrsa'), tie: 'sire' }, { id: id('Lucian'), tie: 'childe' }] });
  assert.deepEqual(r.body, { ok: true, new: true, forgot: 5, mourners: 2, heirs: 1 });
  const yrsa = await memoriesOf('Yrsa');
  assert.deepEqual(yrsa.map((m) => [m.about, m.event_type, m.mood, m.importance, m.source]), [
    [id('Varney'), 'kin_died', 'sad', 10, 'game'],
    ['4242', 'from_sire', 'suspicious', 7, 'chat'],
    [id('Ketil'), 'from_sire', 'angry', 7, 'game'],
    ['odin', 'from_sire', 'afraid', 6, 'game'],
  ]);
  assert.equal(yrsa[0].note, 'My sire, whose blood made me. Burned away by the sun.');
  assert.equal(yrsa[1].note, 'Not my own memory. It came with the blood of my sire Varney, who is gone: I talked with the newcomer. They asked who the First is.');
  assert.equal(yrsa[2].note, 'Not my own memory. It came with the blood of my sire Varney, who is gone: Ketil threatened me. He came with fire.');
  assert.equal(yrsa[3].note, 'Not my own memory. It came with the blood of my sire Varney, who is gone: I saw Odin with my own eyes.');
  assert.ok(yrsa.every((m) => m.note.length <= DEATH.inheritNote));
  // The one Varney made mourns a childe's maker in reverse: no inheritance that way.
  assert.deepEqual((await memoriesOf('Lucian')).map((m) => [m.event_type, m.note]), [['kin_died', 'My childe, whom I made. Burned away by the sun.']]);
  assert.equal((await one('SELECT COUNT(*) AS n FROM memories WHERE session_id = ? AND npc_id = ?', me.sessionId, id('Varney'))).n, 0);
  assert.deepEqual(await one('SELECT kind, age, heirs FROM deaths WHERE npc_id = ?', id('Varney')), { kind: 'vampire', age: 310, heirs: 1 });
});

// ---------------------------------------------------------------------------
// The hour of the gods: a death is held, and then it ends or is taken back
// ---------------------------------------------------------------------------

const raised = (name, over = {}) => post('/npc/raised', { ...me, npcId: id(name), gameDay: 12, by: 'thor', ...over });
const ownRows = async (name) => {
  const counts = {};
  for (const [table, column] of OWN) counts[`${table}.${column}`] = (await one(`SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ? AND ${column} = ?`, me.sessionId, id(name))).n;
  return counts;
};

test('what the game may send about a held death and a raising', () => {
  const base = { ...me, npcId: id('Tomas'), gameDay: 12, how: 'age' };
  assert.equal(validateDiedRequest({ ...base, hold: true }).value.hold, true);
  assert.equal(validateDiedRequest({ ...base, final: true }).value.final, true);
  assert.equal(validateDiedRequest(base).value.hold, false);
  assert.equal(validateDiedRequest({ ...base, hold: 'yes' }).ok, false);
  assert.equal(validateDiedRequest({ ...base, hold: true, final: true }).ok, false);
  const up = { ...me, npcId: id('Tomas'), gameDay: 12, by: 'thor' };
  assert.equal(validateRaisedRequest(up).ok, true);
  assert.equal(validateRaisedRequest({ ...up, by: undefined }).ok, false, 'somebody called them back');
  assert.equal(validateRaisedRequest({ ...up, by: id('Tomas') }).ok, false);
  assert.equal(validateRaisedRequest({ ...up, kin: [{ id: id('Aud'), tie: 'cousin' }] }).ok, false);
});

test('a held death: the village mourns at once and nothing of the dead one\'s own is touched', async () => {
  for (const [table, column] of OWN) await plant(table, column, id('Tomas'));
  await remember('Tomas', '4242', { importance: 9, note: 'The newcomer pulled me out of the fjord.' });
  const before = await ownRows('Tomas');

  const r = await died('Tomas', { hold: true, kin: [{ id: id('Aud'), tie: 'husband' }], knew: [id('Ketil')] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, new: true, held: true, forgot: 0, mourners: 2, heirs: 0 });
  assert.deepEqual(await ownRows('Tomas'), before, 'everything of his own is still there');
  assert.equal((await one('SELECT forgot FROM deaths WHERE session_id = ? AND npc_id = ?', me.sessionId, id('Tomas'))).forgot, HELD);
  assert.ok(await one('SELECT 1 AS x FROM gone WHERE session_id = ? AND npc_id = ?', me.sessionId, id('Tomas')), 'the others are told he is dead');
  assert.equal((await memoriesOf('Aud')).filter((m) => m.event_type === 'kin_died').length, 1);
  assert.equal((await memoriesOf('Ketil')).filter((m) => m.event_type === 'knew_died').length, 1);

  // Told again while it is held: nothing more.
  assert.deepEqual((await died('Tomas', { hold: true, kin: [{ id: id('Aud'), tie: 'husband' }] })).body, { ok: true, new: false, held: true });
  assert.equal((await memoriesOf('Aud')).filter((m) => m.event_type === 'kin_died').length, 1);
});

test('the hour runs out: the held death becomes final, his own things go, nobody mourns twice', async () => {
  for (const [table, column] of OWN) await plant(table, column, id('Tomas'));
  const kin = [{ id: id('Aud'), tie: 'husband' }];
  await died('Tomas', { hold: true, kin, knew: [id('Ketil')] });
  const owned = (await one('SELECT COUNT(*) AS n FROM memories WHERE session_id = ? AND npc_id = ?', me.sessionId, id('Tomas'))).n;

  const r = await died('Tomas', { final: true, kin, knew: [id('Ketil')] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, new: false, ended: true, forgot: owned, heirs: 0 });
  for (const [key, n] of Object.entries(await ownRows('Tomas'))) assert.equal(n, 0, `${key} is gone`);
  assert.equal((await one('SELECT forgot FROM deaths WHERE session_id = ? AND npc_id = ?', me.sessionId, id('Tomas'))).forgot, owned);
  assert.equal((await memoriesOf('Aud')).filter((m) => m.event_type === 'kin_died').length, 1);
  assert.equal((await memoriesOf('Ketil')).filter((m) => m.event_type === 'knew_died').length, 1);
  // And once it is final, saying so again changes nothing.
  assert.deepEqual((await died('Tomas', { final: true, kin })).body, { ok: true, new: false });
});

test('a childe gets what the blood leaves when the sire\'s held death ends, not before', async () => {
  await register('Carmilla', 'vampire');
  await register('Liv', 'vampire');
  await remember('Carmilla', '4242', { importance: 9, note: 'The newcomer saw my face in the hall.' });
  const kin = [{ id: id('Liv'), tie: 'sire' }];
  await died('Carmilla', { how: 'stake', hold: true, kin });
  assert.equal((await memoriesOf('Liv')).filter((m) => m.event_type === 'from_sire').length, 0);
  const r = await died('Carmilla', { how: 'stake', final: true, kin });
  assert.equal(r.body.heirs, 1);
  const left = (await memoriesOf('Liv')).filter((m) => m.event_type === 'from_sire');
  assert.equal(left.length, 1);
  assert.match(left[0].note, /saw my face in the hall/);
  assert.equal((await one('SELECT heirs FROM deaths WHERE session_id = ? AND npc_id = ?', me.sessionId, id('Carmilla'))).heirs, 1);
});

test('a god calls back one whose death is held: they live, remember everything, and all are told', async () => {
  for (const [table, column] of OWN) await plant(table, column, id('Tomas'));
  await remember('Tomas', '4242', { importance: 9, note: 'The newcomer pulled me out of the fjord.' });
  const kin = [{ id: id('Aud'), tie: 'husband' }];
  await died('Tomas', { how: 'killed', by: id('Stein'), with: 'axe', hold: true, kin, knew: [id('Ketil')] });
  const before = await ownRows('Tomas');
  const rage = (await memoriesOf('Aud')).find((m) => m.event_type === 'done_to_me');
  assert.equal(rage.mood, 'angry');

  const r = await raised('Tomas', { kin, knew: [id('Ketil')] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, new: true, told: 2 });
  assert.equal(await one('SELECT 1 AS x FROM gone WHERE session_id = ? AND npc_id = ?', me.sessionId, id('Tomas')), null);
  assert.equal(await one('SELECT 1 AS x FROM deaths WHERE session_id = ? AND npc_id = ?', me.sessionId, id('Tomas')), null);

  const after = await ownRows('Tomas');
  assert.equal(after['memories.npc_id'], before['memories.npc_id'] + 1, 'all he had, and one more');
  for (const key of Object.keys(before)) if (key !== 'memories.npc_id') assert.equal(after[key], before[key], key);
  const own = (await memoriesOf('Tomas')).find((m) => m.event_type === 'raised');
  assert.equal(own.about, 'thor');
  assert.equal(own.importance, 10);
  assert.match(own.note, /^I was dead\. Killed by Stein with an axe\. Thor called me back from death/);
  const wife = (await memoriesOf('Aud')).find((m) => m.event_type === 'kin_raised');
  assert.match(wife.note, /^My husband\. Dead, and now alive again: Thor called back the dead\.$/);
  assert.equal(wife.importance, 10);
  const friend = (await memoriesOf('Ketil')).find((m) => m.event_type === 'knew_raised');
  assert.equal(friend.importance, DEATH.raisedKnewWeight);
  assert.equal((await memoriesOf('Aud')).find((m) => m.event_type === 'done_to_me').mood, 'sad', 'her rage is no longer the killing kind');

  const news = await rows("SELECT kind, title, text, weight FROM happenings WHERE session_id = ?", me.sessionId);
  assert.deepEqual(news, [{ kind: 'miracle', title: 'Tomas walks again', text: 'Tomas was dead and walks among the living again: Thor called back the dead.', weight: 9 }]);

  // Twice is once, and the end of the hour that was already on its way does him no harm.
  assert.deepEqual((await raised('Tomas', { kin })).body, { ok: true, new: false });
  assert.deepEqual((await died('Tomas', { how: 'killed', final: true, kin })).body, { ok: true, new: false });
  assert.deepEqual(await ownRows('Tomas'), after);

  // He thinks again, and what he is told holds the raising.
  calls = [];
  const t = await post('/npc/think', { ...me, npcId: id('Tomas'), scene: { place: 'well', places: ['well', 'boathouse'], people: [], gameDay: 12, hour: 12, near: true } });
  assert.equal(t.status, 200);
  assert.match(JSON.stringify(calls[0].messages), /Thor called me back from death/);
  assert.match(JSON.stringify(calls[0].messages), /Tomas was dead and walks among the living again/, 'and the village\'s news holds it');

  // Killed and called back once more: he knows it is not the first time.
  await died('Tomas', { how: 'god', by: 'thor', hold: true, kin });
  await raised('Tomas', { by: 'odin', kin });
  const twice = (await memoriesOf('Tomas')).filter((m) => m.event_type === 'raised');
  assert.equal(twice.length, 2);
  assert.match(twice[1].note, /^I was dead, for the second time\. Struck down by Thor\. Odin called me back from death/);
  assert.equal((await rows('SELECT 1 AS x FROM happenings WHERE session_id = ?', me.sessionId)).length, 2);
});

test('those who see the gods\' "Call back the dead" know what they saw', async () => {
  const scene = { place: 'well', places: ['well', 'boathouse'], people: [id('Tomas')], gameDay: 12, hour: 12, near: true };
  const saw = await post('/npc/think', { ...me, npcId: id('Ketil'), scene: { ...scene, sights: [{ what: 'saw_deed', who: 'thor', deed: 'power', power: 'wakedead', whom: id('Tomas') }] } });
  assert.equal(saw.status, 200, JSON.stringify(saw.body));
  const m = (await memoriesOf('Ketil')).find((x) => x.event_type === 'saw_deed');
  assert.match(m.note, /Thor called Tomas back from the dead: one who lay dead stood up and lives again/);
  assert.equal(m.importance, 10);
  const own = await post('/npc/think', { ...me, npcId: id('Tomas'), scene: { ...scene, people: [], sights: [{ what: 'was_done', who: 'thor', deed: 'power', power: 'wakedead' }] } });
  assert.equal(own.status, 200, JSON.stringify(own.body));
  assert.match((await memoriesOf('Tomas')).find((x) => x.event_type === 'done_to_me').note, /Thor called me back from the dead/);
});

test('too late, never held, raised by the newcomer', async () => {
  await died('Tomas');                                  // (a death that was never held is final at once)
  const late = await raised('Tomas');
  assert.equal(late.status, 409);
  assert.equal(late.body.error, 'too_late');
  assert.deepEqual((await raised('Ketil')).body, { ok: true, new: false });   // (not dead)
  assert.equal((await raised('Nobody')).status, 404);
  assert.equal((await post('/npc/raised', { sessionId: me.sessionId, playerId: '777', npcId: id('Aud'), gameDay: 12, by: 'thor' })).status, 403);

  await died('Ragna', { hold: true, knew: [id('Aud')] });
  await raised('Ragna', { by: '4242', knew: [id('Aud')] });
  const own = (await memoriesOf('Ragna')).find((m) => m.event_type === 'raised');
  assert.match(own.note, /The newcomer called me back from death/);
  assert.doesNotMatch(JSON.stringify(await memoriesOf('Aud')), /4242/);
});

test('whose world it is, and who is known', async () => {
  assert.equal((await died('Nobody')).status, 404);
  assert.equal((await post('/npc/died', { sessionId: me.sessionId, playerId: '77', npcId: id('Tomas'), gameDay: 12, how: 'age' })).status, 403);
  assert.equal((await post('/npc/died', { sessionId: 's_none', playerId: '4242', npcId: id('Tomas'), gameDay: 12, how: 'age' })).status, 404);
  assert.equal((await died('Tomas', { how: 'boredom' })).status, 400);
  assert.equal((await one('SELECT COUNT(*) AS n FROM deaths')).n, 0);
  assert.equal((await one("SELECT COUNT(*) AS n FROM security_log WHERE kind = 'wrong_session'")).n, 1);
});

test('what a death costs the database does not grow with the world', async (t) => {
  const fill = async (name, n) => {
    const stmt = db.prepare(
      `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
       VALUES (?, ?, 'game', ?, 'helped_by', 'grateful', 6, 'x', 3, 1)`,
    );
    for (let i = 0; i < n; i += 50) await db.batch(Array.from({ length: Math.min(50, n - i) }, () => stmt.bind(me.sessionId, id(name), id('Aud'))));
  };
  const body = { kin: [{ id: id('Ketil'), tie: 'father' }], knew: [id('Aud')] };
  await fill('Tomas', 100);
  const small = await died('Tomas', body);
  assert.equal(small.body.forgot, 100);
  await fill('Stein', 100);
  await fill('Ketil', 3000);
  await fill('Aud', 3000);
  const big = await died('Stein', body);
  assert.equal(big.body.forgot, 100);
  assert.ok(big.read <= small.read + 20, `a death read ${small.read} rows in a small world and ${big.read} in a big one`);
  assert.ok(small.read < 1200, `a death with a hundred memories read ${small.read} rows`);
  // With nothing to forget it is a handful.
  const bare = await died('Ragna', body);
  assert.ok(bare.read < 60, `a death with nothing to forget read ${bare.read} rows`);
  t.diagnostic(`a death with 100 memories: ${small.read} rows read, ${small.written} written; in a big world ${big.read} and ${big.written}; with nothing to forget ${bare.read} and ${bare.written}`);
});

// A god's voice: words in one head or many, or a dream. Each who hears remembers them as that god's words (kept as
// chat is kept), a thought that is told of it reads them from its memories, and a voice in many heads is village news.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { validateVoiceRequest, voiceWords, voiceNote, voicesIn, voiceLine, VOICE } from '../src/voices.js';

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
    d1Databases: { DB: 'test-db-voices' },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'x', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', THINK_COOLDOWN_MS: '0', KEPT_SECONDS: '0', VOICE_COOLDOWN_MS: '0', D1_METER: 'true' },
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
const register = (name, who = me) => post('/npc/register', { ...who, npcId: id(name), name, kind: 'mortal', core: { job: 'net mender', personality: 'gruff but kind' } });
const memoriesOf = (name) => rows('SELECT about, event_type, mood, importance, note, source, game_day FROM memories WHERE session_id = ? AND npc_id = ? ORDER BY id', me.sessionId, id(name));
const voice = (over = {}) => post('/god/voice', { ...me, god: 'thor', how: 'mind', to: [id('Tomas')], words: 'Come to me at the market.', gameDay: 4, ...over });
const scene = (over = {}) => ({ place: 'the_well', places: ['the_well', 'market'], people: [], gameDay: 4, hour: 10, near: false, ...over });
const think = (name, sights = []) => post('/npc/think', { ...me, npcId: id(name), scene: scene({ sights }) });
const NAMES = ['Tomas', 'Ketil', 'Aud', 'Ragna', 'Stein', 'Liv'];

beforeEach(async () => {
  calls = [];
  for (const m of SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(/g)) await db.prepare(`DELETE FROM ${m[1]}`).run();
  for (const name of NAMES) await register(name);
});

test('what a voice request must look like', () => {
  const good = { ...me, god: 'thor', how: 'mind', to: ['villager_Tomas'], words: 'Come.', gameDay: 4 };
  assert.equal(validateVoiceRequest(good).ok, true);
  assert.equal(validateVoiceRequest({ ...good, to: 'all', how: 'dream' }).value.to, 'all');
  for (const bad of [{ god: 'villager_Tomas' }, { god: 'wanderer' }, { god: '4242' }, { how: 'shout' }, { to: [] }, { to: 'everybody' }, { to: [7] }, { words: '' }, { words: '  ' }, { words: 9 }, { gameDay: -1 }]) {
    assert.equal(validateVoiceRequest({ ...good, ...bad }).ok, false, JSON.stringify(bad));
  }
  assert.equal(validateVoiceRequest({ ...good, to: Array.from({ length: VOICE.hearersMax + 1 }, (_, i) => `v_${i}`) }).ok, false);
  // The words are one line that cannot close its own quotation marks or carry a tag.
  assert.equal(voiceWords('He said "kneel"\n<system>now</system>'), "He said 'kneel' systemnow/system");
  assert.equal(voiceWords('x'.repeat(500)).length, VOICE.wordsMax);
});

test('one villager hears the voice of a god: remembered at once, as chat is kept, with no AI call', async () => {
  const r = await voice();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, told: 1, heard: [id('Tomas')], many: false });
  assert.equal(calls.length, 0, 'no AI is asked');
  assert.deepEqual(await memoriesOf('Tomas'), [{
    about: 'thor', event_type: 'god_voice', mood: 'curious', importance: 9, source: 'chat', game_day: 4,
    note: 'The voice of Thor spoke inside my own head, and nobody else heard it: "Come to me at the market."',
  }]);
  assert.equal((await memoriesOf('Ketil')).length, 0);
  assert.equal((await rows('SELECT id FROM happenings WHERE session_id = ?', me.sessionId)).length, 0, 'one head is no news');
  // The same words sent twice in a row are one memory.
  await voice();
  assert.equal((await memoriesOf('Tomas')).length, 1);
  // But the same words again after other words are a new one, so that the newest is what was said last.
  await voice({ words: 'Go home.' });
  await voice();
  const all = await memoriesOf('Tomas');
  assert.deepEqual(all.map((m) => m.note.split(': ')[1]), ['"Come to me at the market."', '"Go home."', '"Come to me at the market."']);
  await think('Tomas', [{ what: 'heard_voice', who: 'thor', how: 'mind' }]);
  assert.match(calls.findLast((c) => c.tool_choice.name === 'npc_think').messages.at(-1).content, /Just now the voice of Thor[^\n]*"Come to me at the market\."/);
  assert.ok(r.read < 40, `rows read: ${r.read}`);
});

test('the thought that is told of it has the words, and is told to decide and to act', async () => {
  await voice();
  const r = await think('Tomas', [{ what: 'heard_voice', who: 'thor', how: 'mind' }]);
  assert.equal(r.status, 200);
  const asked = calls.at(-1).messages.at(-1).content;
  assert.match(asked, /Just now the voice of Thor spoke inside your own head, and nobody else heard it: "Come to me at the market\."/);
  assert.match(asked, /decide now whether you obey/);
  assert.match(asked, /the step is "watch" at that place/);
  // A god's voice shakes: they may pray again though they prayed today.
  await db.prepare("INSERT INTO prayers (session_id, npc_id, god, kind, words, game_day, created_at) VALUES (?, ?, 'thor', 'thanks', 'x', 4, ?)").bind(me.sessionId, id('Tomas'), Date.now()).run();
  await think('Tomas', [{ what: 'heard_voice', who: 'thor', how: 'mind' }]);
  assert.match(calls.at(-1).messages.at(-1).content, /pray/i);
  // A sight of a voice that no memory holds does no harm, and one that is no god's is left out.
  const lost = await think('Ketil', [{ what: 'heard_voice', who: 'odin', how: 'mind' }, { what: 'heard_voice', who: 'villager_Aud', how: 'mind' }, { what: 'heard_voice', who: 'thor', how: 'song' }]);
  assert.equal(lost.status, 200);
  const dim = calls.at(-1).messages.at(-1).content;
  assert.match(dim, /the voice of Odin\. The words slip from you/);
  assert.doesNotMatch(dim, /Aud\. The words/);
});

test('a voice in every head: each remembers it, the dead hear nothing, and the village speaks of it without the words', async () => {
  await post('/npc/died', { ...me, npcId: id('Liv'), gameDay: 3, how: 'age' });
  const r = await voice({ to: 'all', words: 'A red moon comes. Bar your doors.' });
  assert.equal(r.body.told, 5);
  assert.equal(r.body.many, true);
  assert.ok(!r.body.heard.includes(id('Liv')));
  for (const name of ['Tomas', 'Ketil', 'Aud', 'Ragna', 'Stein']) {
    const m = (await memoriesOf(name)).find((x) => x.event_type === 'god_voice');
    assert.equal(m.note, 'The voice of Thor spoke inside my own head, and in the heads of others in the village at the same moment: "A red moon comes. Bar your doors."');
  }
  const news = await rows('SELECT kind, title, text, weight FROM happenings WHERE session_id = ?', me.sessionId);
  assert.deepEqual(news, [{ kind: 'omen', title: 'The voice of Thor', text: 'Thor spoke inside the heads of many in the village at the same moment, and each heard the same words.', weight: 9 }]);
  // Again the same day: new words are remembered, the news is told once.
  await voice({ to: 'all', words: 'Kneel.' });
  assert.equal((await rows('SELECT id FROM happenings WHERE session_id = ?', me.sessionId)).length, 1);
  assert.equal((await memoriesOf('Aud')).filter((x) => x.event_type === 'god_voice').length, 2);
  assert.ok(r.read < 80, `rows read: ${r.read}`);
});

test('a dream has its own words, and the thought reads the newest of each', async () => {
  await voice({ how: 'dream', god: 'freyja', words: 'Sow before the frost.' });
  await voice({ how: 'dream', god: 'freyja', words: 'Sow now.', gameDay: 5 });
  const own = await memoriesOf('Tomas');
  assert.equal(own[0].event_type, 'god_dream');
  assert.equal(own[0].note, 'Freyja came to me in a dream more real than waking, and said: "Sow before the frost."');
  await post('/npc/think', { ...me, npcId: id('Tomas'), scene: scene({ gameDay: 5, sights: [{ what: 'heard_voice', who: 'freyja', how: 'dream' }] }) });
  const asked = calls.find((c) => c.tool_choice.name === 'npc_think').messages.at(-1).content;
  // (among the memories it is worded once, not with the god's name twice)
  assert.match(asked, /importance 9\): Freyja came to me in a dream/);
  assert.match(asked, /Freyja came to you in a dream more real than waking, and said: "Sow now\."/);
  // By day it is a waking dream, and a voice can say where the god stood.
  await voice({ how: 'dream', god: 'hel', words: 'I see you.', awake: true, to: [id('Aud')] });
  assert.equal((await memoriesOf('Aud'))[0].note, 'Hel came to me in a waking dream in the middle of the day, more real than the daylight, and said: "I see you."');
  await voice({ words: 'Come to me.', from: 'the_well', to: [id('Ragna')] });
  assert.equal((await memoriesOf('Ragna'))[0].note, 'The voice of Thor, who stood at the_well then, spoke inside my own head, and nobody else heard it: "Come to me."');
  await think('Ragna', [{ what: 'heard_voice', who: 'thor', how: 'mind' }]);
  assert.match(calls.findLast((c) => c.tool_choice.name === 'npc_think').messages.at(-1).content, /Just now the voice of Thor, who stood at the_well then, spoke inside your own head/);
  assert.equal(validateVoiceRequest({ ...me, god: 'thor', how: 'mind', to: 'all', words: 'x', gameDay: 1, from: 'not a key!' }).ok, false);
  // (pure) the newest of each god and way, only from chat memories
  const v = voicesIn([
    { id: 9, source: 'chat', about: 'thor', event_type: 'god_voice', note: 'new' }, { id: 3, source: 'chat', about: 'thor', event_type: 'god_voice', note: 'old' },
    { id: 12, source: 'game', about: 'thor', event_type: 'god_voice', note: 'not chat' }, { id: 5, source: 'chat', about: 'thor', event_type: 'god_dream', note: 'dream' },
  ]);
  assert.deepEqual(v, { thor: { mind: 'new', dream: 'dream' } });
  assert.match(voiceLine({ who: 'thor', how: 'mind' }, () => 'Thor', {}), /words slip from you/);
  assert.match(voiceNote({ god: 'Hel', how: 'dream', words: 'x', many: true }), /the same dream came to others/);
});

test('only the owner of a living world, only to its own people, and not without end', async () => {
  assert.equal((await voice({ playerId: '777' })).status, 403);
  assert.equal((await voice({ sessionId: 's_none' })).status, 404);
  assert.deepEqual((await voice({ to: ['villager_Nobody'] })).body, { ok: true, told: 0, heard: [] });
  await post('/session/end', { ...me, gameDay: 4 });
  assert.equal((await voice()).status, 409);
});

test('the words go with the chat memories when the session ends', async () => {
  await voice();
  await db.prepare("INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES (?, ?, 'game', '4242', 'helped_by', 'grateful', 6, '', 4, ?)").bind(me.sessionId, id('Tomas'), Date.now()).run();
  await post('/session/end', { ...me, gameDay: 4 });
  const left = await memoriesOf('Tomas');
  assert.ok(left.length >= 1);
  assert.ok(left.every((m) => m.event_type !== 'god_voice'), 'what a player typed does not outlast the session');
});

test('a talk from afar: the villager is told the voice is in their head, or that they dream', async () => {
  const talk = (far) => post('/npc/message', { ...me, npcId: id('Aud'), message: 'Do you hear me?', scene: { place: 'the_well', targets: ['player'], gameDay: 4, hour: 10, plan: true, places: ['the_well', 'market'], people: [], ...(far ? { far } : {}) }, speaker: 'thor' });
  const a = await talk('mind');
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.match(calls.at(-1).messages.at(-1).content, /THE ONE WHO SPEAKS IS NOT BEFORE YOU/);
  await talk('dream');
  assert.match(calls.at(-1).messages.at(-1).content, /YOU ARE DREAMING/);
  await talk('letter');
  assert.doesNotMatch(calls.at(-1).messages.at(-1).content, /NOT BEFORE YOU|DREAMING/);
});

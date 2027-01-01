// The village in the evening, end to end: the skald's telling, what two whisper, the stones over the dead.
// The real Worker, a real local database, and a fake Claude.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import {
  eveningForm, gatherDeeds, subjectOf, sanitizeEvening, pickTopic, sanitizeOverheard, tieOf, raisersOf, firstLine, sanitizeStone, plainWords, endWhole, otherBegins,
} from '../src/evening.js';
import { DEATH } from '../src/deaths.js';

const GAME_SECRET = 'test-game-secret';
const SCHEMA = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
let mf;
let db;
let calls;
let answer;

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'evening' },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'a', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', KEPT_SECONDS: '0', THINK_COOLDOWN_MS: '0', CONTENT_RATING: 'restricted', KEEP_CHAT_MEMORY: 'false' },
    outboundService: async (request) => {
      const body = await request.json();
      calls.push(body);
      const input = answer[body.tool_choice.name];
      if (!input) return new Response('{"error":"boom"}', { status: 500 });
      return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: body.tool_choice.name, input }], usage: { input_tokens: 700, output_tokens: 200 } });
    },
  }));
  db = await mf.getD1Database('DB');
  const sql = SCHEMA.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);
  for (const s of sql) await db.prepare(s).run();
});
after(async () => { await mf.dispose(); });

const post = async (path, body) => {
  const r = await mf.dispatchFetch('http://backend.test' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-game-secret': GAME_SECRET }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
};
const rows = async (q, ...b) => (await db.prepare(q).bind(...b).all()).results;
const me = { sessionId: 's_4242', playerId: '4242' };
const id = (n) => `villager_${n}`;
const register = (name, core = {}, who = me) => post('/npc/register', { ...who, npcId: id(name), name, kind: 'mortal', core: { job: 'net mender', personality: 'gruff but kind', ...core } });
const remember = (npc, about, over = {}) => {
  const m = { source: 'game', type: 'saw_deed', mood: 'afraid', importance: 7, note: 'They struck Ketil down by the well.', day: 11, session: me.sessionId, ...over };
  return db.prepare('INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
    .bind(m.session, id(npc), m.source, about, m.type, m.mood, m.importance, m.note, m.day).run();
};
const TOLD = {
  title: 'The Hand at the Well', lines: ['Hear me, you who sit warm!', 'One came over the hill like a wolf out of snow.', 'Ketil stood by the well, and then Ketil lay there.', 'Well-Hand I call them, and I call them that quietly.'],
  calls: [{ who: id('Ragna'), after: 3, say: 'It was not so! I stood there!' }, { who: 'villager_Nobody', after: 1, say: 'Hm.' }],
};
const TALK = {
  lines: [{ you: true, say: 'Did you see their hands?' }, { you: false, say: 'I saw blood. By the well, at dusk.' }, { you: true, say: 'Say it lower.' }, { you: false, say: 'I go no more to the well.' }],
  gist: 'The newcomer struck Ketil down by the well at dusk.', hush: 'And the nets, are they dry?',
};
const evening = (over = {}) => post('/world/evening', { ...me, gameDay: 12, teller: id('Leif'), present: [id('Ragna'), id('Stein')], ...over });
const overheard = (over = {}) => post('/world/overheard', { ...me, gameDay: 12, a: id('Ragna'), b: id('Stein'), hour: 21, ...over });
const died = (name, over = {}) => post('/npc/died', { ...me, npcId: id(name), gameDay: 10, how: 'age', ...over });
const stone = (name, over = {}) => post('/world/stone', { ...me, gameDay: 12, npcId: id(name), ...over });
const prompt = () => calls.at(-1).messages.at(-1).content;

beforeEach(async () => {
  calls = [];
  answer = { npc_evening: TOLD, npc_overheard: TALK, npc_stone: { words: 'No net held better. The sea gave them back.' } };
  for (const m of SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(/g)) await db.prepare(`DELETE FROM ${m[1]}`).run();
  await register('Leif', { job: 'skald', keeper: 'skald' });
  for (const n of ['Ragna', 'Stein', 'Ketil', 'Aud']) await register(n);
});

test('what an evening is made of', () => {
  assert.equal(eveningForm({ events: [{ weight: 3 }], today: 4 }), 'riddle');
  assert.equal(eveningForm({ events: [{ weight: 3 }], today: 5 }), 'old_tale');
  assert.equal(eveningForm({ events: [{ weight: 5 }], today: 5 }), 'deed');
  assert.equal(eveningForm({ deeds: [{}], today: 5 }), 'deed');
  const deeds = gatherDeeds([
    { npcId: 'a', about: '1', mood: 'afraid', importance: 7, note: 'x', gameDay: 2 }, { npcId: 'b', about: '1', mood: 'angry', importance: 9, note: 'x', gameDay: 2 },
    { npcId: 'a', about: 'c', mood: 'happy', importance: 4, note: 'y', gameDay: 1 },
  ]);
  assert.deepEqual(deeds.map((d) => [d.about, d.weight, d.seen.length]), [['c', 4, 1], ['1', 9, 2]]);
  assert.equal(subjectOf(deeds), '1');
  assert.equal(subjectOf([]), null);
  const t = sanitizeEvening({ ...TOLD, lines: ['"Hear me!"', ...TOLD.lines] }, { present: [id('Ragna')] });
  assert.equal(t.lines[0], 'Hear me!');
  assert.deepEqual(t.calls, [{ who: id('Ragna'), after: 3, say: 'It was not so! I stood there!' }]);
  assert.equal(sanitizeEvening({ ...TOLD, lines: ['one', 'two'] }, { present: [] }), null);
});

test('the skald tells of what was done, once an evening, and those who heard it keep it', async () => {
  await remember('Ragna', '4242');
  await remember('Stein', '4242', { mood: 'angry' });
  await remember('Ragna', '4242', { source: 'chat', type: 'talked_with', note: 'SECRET-TYPED-WORDS' });
  await remember('Ragna', 'villager_Aud', { source: 'gossip', type: 'heard_from', note: 'SECRET-RUMOUR' });
  const first = await evening();
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.form, 'deed');
  assert.equal(first.body.about, '4242');
  assert.equal(first.body.lines.length, 4);
  assert.deepEqual(first.body.calls.map((c) => c.who), [id('Ragna')]);
  assert.equal(first.body.held, false);
  assert.match(prompt(), /They struck Ketil down by the well/);
  assert.match(prompt(), /saw it: .*villager_Ragna, who was afraid/);
  assert.match(prompt(), /villager_Stein, who was angry/);
  assert.doesNotMatch(JSON.stringify(calls), /SECRET|4242/, 'nothing typed, no rumour and no id');
  assert.deepEqual(calls[0].tools.map((t) => t.name), ['npc_evening'], 'its form is sent alone');

  const again = await evening();
  assert.equal(again.body.again, true);
  assert.equal(again.body.title, TOLD.title);
  assert.equal(calls.length, 1, 'asked again the same evening costs nothing');

  const held = await post('/world/evening/held', { ...me, gameDay: 12, id: first.body.id, present: [id('Ragna'), id('Stein'), id('Nobody')] });
  assert.deepEqual(held.body, { ok: true, heard: 2 });
  assert.equal((await post('/world/evening/held', { ...me, gameDay: 12, id: first.body.id, present: [id('Ragna')] })).body.again, true);
  const kept = await rows("SELECT npc_id, about, note FROM memories WHERE event_type = 'gathering' ORDER BY npc_id");
  assert.deepEqual(kept.map((r) => r.npc_id), [id('Leif'), id('Ragna'), id('Stein')]);
  assert.match(kept[1].note, /Leif stood up by the fire .*"The Hand at the Well"/);

  // the next evening: the old deeds are told, only new ones count
  const next = await evening({ gameDay: 13 });
  assert.equal(next.body.form, 'old_tale');
  assert.match(prompt(), /What you told last time was called "The Hand at the Well"/);
  assert.doesNotMatch(prompt(), /struck Ketil/);
  await remember('Stein', '4242', { note: 'They pulled Aud out of the river.', day: 14, mood: 'grateful' });
  assert.equal((await evening({ gameDay: 14 })).body.form, 'deed');
  assert.match(prompt(), /out of the river/);
});

test('an evening that cannot be told', async () => {
  assert.equal((await evening({ teller: id('Nobody') })).status, 404);
  assert.equal((await evening({ present: [] })).status, 409);
  assert.equal((await evening({ playerId: '1' })).status, 403);
  assert.equal((await evening({ gameDay: 'x' })).status, 400);
  await died('Ragna');
  await died('Stein');
  assert.equal((await evening()).status, 409, 'the dead do not listen');
  await register('Stein');
  answer.npc_evening = null;
  assert.equal((await evening()).status, 502);
  assert.equal((await rows('SELECT * FROM evenings')).length, 0, 'it can be asked again');
  answer.npc_evening = TOLD;
  assert.equal((await evening()).status, 200);
});

test('two at once do not both pay for the same evening', async () => {
  const both = await Promise.all([evening(), evening()]);
  assert.equal(calls.length, 1);
  assert.ok(both.some((r) => r.status === 200));
});

test('what is too long ends where a sentence or a clause ends', () => {
  assert.equal(endWhole('Short and whole.', 40), 'Short and whole.');
  assert.equal(endWhole('They seized the beast by the scruff. Then it ran off into the night, howling.', 50), 'They seized the beast by the scruff.');
  assert.equal(endWhole('They seized the beast by the scruff, and it ran off into the night howling', 50), 'They seized the beast by the scruff.');
  assert.equal(endWhole('one two three four five six seven', 20), 'one two three...');
});

test('whom two whisper about', () => {
  const m = (about, importance, gameDay) => ({ id: 1, about, importance, gameDay, mood: 'calm', note: '' });
  const base = { a: 'a', b: 'b', today: 10 };
  assert.equal(pickTopic({ ...base, mine: [m('x', 9, 9), m('b', 10, 10)], theirs: [m('y', 5, 10), m('a', 9, 10)] }), 'y');
  assert.equal(pickTopic({ ...base, mine: [m('x', 9, 9)], theirs: [m('x', 9, 9), m('y', 5, 10)] }), 'x');
  assert.equal(pickTopic({ ...base, mine: [m('x', 9, 9)], theirs: [m('y', 5, 10)], lately: ['y'] }), 'x');
  assert.equal(pickTopic({ ...base, mine: [m('x', 9, 2), m('y', 2, 10)] }), null, 'old or light things are not whispered about');
  assert.equal(sanitizeOverheard({ ...TALK, lines: TALK.lines.filter((l) => l.you) }), null, 'a talk has two in it');
  assert.equal(sanitizeOverheard({ ...TALK, hush: '' }).hush, 'Hush. Not now.');
  assert.equal(sanitizeOverheard({ ...TALK, hush: 'Say it lower.' }).hush, 'Hush. Not now.');
});

test('the one who has the newest to tell begins', () => {
  const m = (gameDay, importance = 5) => ({ gameDay, importance });
  assert.equal(otherBegins([m(3)], [m(4)]), true);
  assert.equal(otherBegins([m(4)], [m(3, 9)]), false);
  assert.equal(otherBegins([m(4)], [m(4)]), false);
  assert.equal(otherBegins([m(4)], [m(4, 8)]), true);
  assert.equal(otherBegins([], [m(1)]), true);
  assert.equal(otherBegins([m(1)], []), false);
});

test('two whisper about what they saw, and it becomes gossip like any other', async () => {
  assert.deepEqual((await overheard()).body, { lines: null, reason: 'nothing_to_tell' });
  assert.equal(calls.length, 0);
  await remember('Stein', '4242');
  const r = await overheard();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.about, '4242');
  assert.deepEqual(r.body.lines.map((l) => l.who), [id('Stein'), id('Ragna'), id('Stein'), id('Ragna')]); // (it is Stein's to tell, so Stein begins)
  assert.equal(r.body.hush, TALK.hush);
  assert.match(prompt(), /You talk about the newcomer/);
  assert.match(prompt(), /What Ragna remembers of it \("I" and "me" is Ragna, never you/);
  assert.match(prompt(), /The newest of it, which you must bring up: yesterday: "/);
  assert.match(prompt(), /\nYou begin /);
  // (the last thing asked: no clue that nobody saw)
  assert.match(prompt().split('\n').at(-1), /^Somebody may be listening.*Never add a sign that is not listed/);
  assert.doesNotMatch(JSON.stringify(calls), /4242/);
  assert.equal((await post('/npc/told', { ...me, tellId: r.body.id, gameDay: 12, caught: '4242' })).body.heard, true);
  const gossip = await rows("SELECT npc_id, note FROM memories WHERE source = 'gossip'");
  assert.equal(gossip.length, 1);
  assert.equal(gossip[0].npc_id, id('Ragna'));
  assert.match(gossip[0].note, /^Stein told me, when nobody heard: The newcomer struck Ketil/);
  const caught = await rows("SELECT npc_id, about, mood, note FROM memories WHERE note LIKE '%came upon us%' ORDER BY npc_id");
  assert.deepEqual(caught.map((c) => [c.npc_id, c.about]), [[id('Ragna'), '4242'], [id('Stein'), '4242']]);
  assert.equal(caught[0].note, 'Stein and I were talking low about them, and the newcomer came upon us. They may have heard it.');
  // the same two do not go over the same one again at once
  assert.equal((await overheard()).body.lines, null);
  // but the game may ask for it
  assert.ok((await overheard({ about: '4242' })).body.lines);
  assert.equal((await overheard({ b: id('Ragna') })).status, 400);
  assert.equal((await overheard({ playerId: '1' })).status, 403);
  // and it goes when the player leaves, as everything does that may hold what was typed
  await post('/session/end', me);
  assert.equal((await rows('SELECT * FROM tellings')).length, 0);
});

test('whose stone it is, and what stands first on it', () => {
  for (const tie of DEATH.ties) assert.equal(tieOf({ kin: 'My own kin. Old age.', sire: 'My sire, whose blood made me. Old age.', childe: 'My childe, whom I made. Old age.' }[tie] || `My ${tie}. Old age.`), tie);
  assert.equal(tieOf('One I knew well. Old age.'), null);
  const r = raisersOf([{ id: 'c', name: 'Bo', note: 'My brother. x' }, { id: 'a', name: 'Tor', note: 'My father. x' }, { id: 'b', name: 'Liv', note: 'My father. x' }]);
  assert.deepEqual(r.map((x) => x.name), ['Liv', 'Tor']);
  assert.equal(firstLine({ name: 'Ketil', raisers: r }), 'Liv and Tor raised this stone after Ketil, a good father.');
  assert.equal(firstLine({ name: 'Ketil', raisers: [] }), 'The people of this village raised this stone after Ketil.');
  assert.equal(sanitizeStone({ words: 'x'.repeat(200) }), null, 'half a sentence is not cut in stone');
  assert.equal(sanitizeStone({ words: `They feared no sea. ${'y'.repeat(200)}` }), 'They feared no sea.');
  assert.ok(plainWords('fell').length > 5);
});

test('a stone is raised over the dead, once, by their nearest', async () => {
  await remember('Stein', id('Ketil'), { note: 'Ketil pulled my boat ashore in the storm.', mood: 'grateful' });
  const kin = { kin: [{ id: id('Ragna'), tie: 'father' }], knew: [id('Stein')] };
  assert.equal((await stone('Ketil')).status, 404);
  await died('Ketil', { how: 'killed', by: '4242', with: 'axe', hold: true, ...kin });
  const r = await stone('Ketil');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.line, 'Ragna raised this stone after Ketil, a good father.');
  assert.equal(r.body.words, 'No net held better. The sea gave them back.');
  assert.deepEqual(r.body.by, [id('Ragna')]);
  assert.match(prompt(), /Killed by the newcomer with an axe/);
  assert.match(prompt(), /pulled my boat ashore/);
  assert.equal((await stone('Ketil')).body.again, true);
  assert.equal(calls.length, 1);
  assert.match((await rows("SELECT note FROM memories WHERE npc_id = ? AND note LIKE '%raised a stone%'", id('Ragna')))[0].note, /^I raised a stone after Ketil, my father\. On it stands: No net/);
  assert.equal((await rows("SELECT text FROM happenings WHERE title = 'A stone after Ketil'")).length, 1);
  assert.deepEqual((await post('/world/stones', me)).body.stones.map((s) => s.name), ['Ketil']);
  // the stones stand after the player has left; somebody new of the same name has none
  await post('/session/end', me);
  assert.equal((await rows('SELECT * FROM stones')).length, 1);
  await register('Ketil');
  assert.equal((await rows('SELECT * FROM stones')).length, 0);
});

test('called back by a god, they have no stone, and those who raised it remember', async () => {
  const kin = { kin: [{ id: id('Ragna'), tie: 'father' }], knew: [] };
  await died('Ketil', { how: 'age', hold: true, ...kin });
  assert.equal((await stone('Ketil')).status, 200);
  const r = await post('/npc/raised', { ...me, npcId: id('Ketil'), gameDay: 12, by: 'thor', ...kin });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await rows('SELECT * FROM stones')).length, 0);
  assert.equal((await rows("SELECT note FROM memories WHERE npc_id = ? AND note LIKE '%raised a stone%'", id('Ragna'))).length, 1);
});

test('when the AI cannot be asked there is a stone all the same', async () => {
  answer.npc_stone = null;
  await died('Aud', { how: 'drowned' });
  const r = await stone('Aud');
  assert.equal(r.status, 200);
  assert.equal(r.body.line, 'The people of this village raised this stone after Aud.');
  assert.equal(r.body.words, plainWords('drowned'));
});

test('in a sky world the same words are said of Torstein\'s child', async () => {
  const sky = { sessionId: 's_4242_sky', playerId: '4242' };
  for (const n of ['Leif', 'Ragna']) await register(n, {}, sky);
  await remember('Ragna', '4242', { session: sky.sessionId });
  const r = await post('/world/evening', { ...sky, gameDay: 12, teller: id('Leif'), present: [id('Ragna')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(prompt(), /about Torstein's child/);
  assert.doesNotMatch(prompt(), /newcomer/);
});

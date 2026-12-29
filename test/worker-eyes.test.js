// The villagers' eyes, end to end: what somebody does in front of them is told,
// thought about and remembered; a god who stands there is somebody they see;
// one a god made knows that they are new. The real Worker, a real local
// database, and a fake Claude.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';

const GAME_SECRET = 'test-game-secret';
const USAGE = { input_tokens: 700, cache_read_input_tokens: 3000, output_tokens: 200 };

let mf;
let db;
let calls;
let answer;

const STEP = { do: 'work', at: 'boathouse', with: 'nobody', say: '', reply: '', about: 'nobody' };
const PLAIN = { thought: 'The nets are torn.', mood: 'calm', steps: [STEP], pray_to: 'nobody', pray_for: 'nothing', prayer: '', hail: '', gasp: '', if_i_bump: '', if_bumped: '' };
const thinks = (over = {}) => ({ npc_think: { ...PLAIN, ...over } });

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'eyes' },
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
const think = (over = {}, scene = {}) => post('/npc/think', {
  ...me, npcId: 'villager_Ketil', ...over,
  scene: { place: 'well', places: ['well', 'boathouse', 'home'], people: ['villager_Aud'], gameDay: 3, hour: 12, near: true, eyes: true, ...scene },
});
const say = (message, speaker, npcId = 'villager_Ketil', gameDay = 3) => post('/npc/message', { ...me, npcId, message, speaker, scene: { place: 'well', targets: ['player'], gameDay } });
const prompt = (i = -1) => calls.at(i).messages.at(-1).content;
const rows = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const LIGHTNING = { what: 'saw_deed', who: 'thor', deed: 'kill', whom: 'villager_Gorm', power: 'lightning' };

beforeEach(async () => {
  calls = [];
  answer = thinks();
  for (const t of ['sessions', 'npcs', 'turns', 'memories', 'rate_limits', 'security_log', 'minds', 'tellings', 'prayers', 'faith', 'talks', 'spend']) await db.prepare(`DELETE FROM ${t}`).run();
  for (const v of [villager('Ketil', { job: 'net mender', personality: 'gruff but kind' }), villager('Aud', { job: 'weaver' }), villager('Gorm', { job: 'herder' })]) await post('/npc/register', v);
});

test('what is done in front of a villager is told at once, and stays with them, once', async () => {
  const r = await think({}, { sights: [LIGHTNING, { what: 'saw_deed', who: '4242', deed: 'piss_on', whom: 'villager_Aud' }] });
  assert.equal(r.status, 200);
  assert.match(prompt(), /- You saw it with your own eyes, just now: Thor killed Gorm with lightning out of the sky\./);
  assert.match(prompt(), /- You saw it with your own eyes, just now: the newcomer pissed on Aud\./);
  assert.match(prompt(), /What you just saw comes first now\./);
  // The game tells it again (a thought that failed is asked anew): still one memory of each.
  await think({}, { sights: [LIGHTNING] });
  assert.deepEqual(await rows('SELECT about, source, event_type, mood, importance, note, game_day FROM memories ORDER BY id'), [
    { about: 'thor', source: 'game', event_type: 'saw_deed', mood: 'afraid', importance: 10, note: 'I saw it myself: Thor killed Gorm with lightning out of the sky.', game_day: 3 },
    { about: '4242', source: 'game', event_type: 'saw_deed', mood: 'angry', importance: 8, note: 'I saw it myself: the newcomer pissed on Aud.', game_day: 3 },
  ]);
  // The next thought, with nothing new, has it as a memory, and so has a talk: with the newcomer, and with Thor.
  await think();
  assert.match(prompt(), /- day 3 \(felt afraid, importance 10\): I saw it myself: Thor killed Gorm with lightning out of the sky\./);
  assert.equal(/What you just saw comes first/.test(prompt()), false);
  answer = { npc_act: { say: 'Aye.', action: 'none', target: 'nobody' } };
  await say('Good day.');
  assert.match(prompt(), /I saw it myself: the newcomer pissed on Aud\./);
  await say('Do you know me?', 'thor');
  assert.match(prompt(), /I saw it myself: Thor killed Gorm with lightning out of the sky\./);
});

test('the one it was done to remembers it hardest, and it does not go when the player leaves', async () => {
  await think({ npcId: 'villager_Aud' }, { people: ['villager_Ketil'], sights: [{ what: 'was_done', who: '4242', deed: 'piss_on', whom: 'villager_Ketil' }] });
  assert.match(prompt(), /- It was done to YOU, just now: the newcomer pissed on you\./);
  assert.deepEqual(await rows('SELECT npc_id, event_type, mood, importance, note FROM memories'), [
    { npc_id: 'villager_Aud', event_type: 'done_to_me', mood: 'angry', importance: 9, note: 'It was done to me: the newcomer pissed on me.' },
  ]);
  await post('/session/end', me);
  await post('/npc/register', villager('Aud', { job: 'weaver' }));
  answer = { npc_act: { say: 'You!', action: 'none', target: 'nobody' } };
  await say('Good day.', 'self', 'villager_Aud', 9);
  assert.match(prompt(), /- day 3 \(felt angry, importance 9\): It was done to me: the newcomer pissed on me\./);
});

test('a deed or a power the backend has no words for is left out, never refused', async () => {
  const r = await think({}, { sights: [
    { what: 'saw_deed', who: 'thor', deed: 'next_years_deed' },
    { what: 'saw_deed', who: 'odin', deed: 'power', power: 'lore' },
    { what: 'saw_deed', who: 'thor', deed: 'power', power: 'next_years_power' },
    { what: 'saw_deed', deed: 'constructor' },
  ] });
  assert.equal(r.status, 200);
  assert.match(prompt(), /What just happened:\n- You saw it with your own eyes, just now: Thor did something no human can do\.\n\n/);
  assert.deepEqual(await rows('SELECT note FROM memories'), [{ note: 'I saw it myself: Thor did something no human can do.' }]);
  for (const bad of [{ what: 'saw_deed', deed: 'kill', whom: 'a b' }, { what: 'saw_deed', deed: 'kill', power: '<b>' }, { what: 'saw_deed', deed: 'kill', who: 7 }, { what: 7 }]) {
    assert.equal((await think({}, { sights: [bad] })).status, 400);
  }
  assert.equal((await think({}, { eyes: 'yes' })).status, 400);
});

test('six things seen in a day are kept; what is done to oneself always is', async () => {
  const powers = ['lightning', 'goats', 'storm', 'fair', 'hail', 'roar', 'belt', 'lift', 'valley'];
  for (let i = 0; i < powers.length; i += 3) {
    await think({}, { sights: powers.slice(i, i + 3).map((power) => ({ what: 'saw_deed', who: 'thor', deed: 'power', power })) });
  }
  await think({}, { sights: [{ what: 'was_done', who: 'thor', deed: 'power', power: 'lift' }] });
  assert.deepEqual(await rows('SELECT event_type, COUNT(*) AS n FROM memories GROUP BY event_type ORDER BY event_type'), [
    { event_type: 'done_to_me', n: 1 }, { event_type: 'saw_deed', n: 6 },
  ]);
  await think({}, { gameDay: 4, sights: [{ what: 'saw_deed', who: 'thor', deed: 'power', power: 'valley' }] });
  assert.equal((await rows("SELECT COUNT(*) AS n FROM memories WHERE event_type = 'saw_deed'"))[0].n, 7);
});

test('a god who stands there is somebody they see, know, and may go to', async () => {
  answer = thinks({ steps: [{ ...STEP, do: 'kneel', at: 'well', say: 'Thor!' }, { ...STEP, do: 'talk_to', with: 'thor', say: 'Lord, my nets are empty.', reply: 'I will fill them.', about: 'villager_Gorm' }], hail: 'Hail, Thunderer!', gasp: 'Thor keep us! *falls back*' });
  const r = await think({}, { people: ['villager_Aud', 'thor'] });
  assert.match(prompt(), /People close enough to talk to:\n- villager_Aud: Aud \(weaver\)\n- thor: Thor himself, the god, in his own shape\. No human: you know at once who he is\n/);
  assert.match(prompt(), /Thor is here among you, in plain sight\. Nobody goes on as if nothing were there/);
  assert.equal(/newcomer is close by/.test(prompt()), false);
  assert.deepEqual(r.body.steps, [
    { do: 'kneel', at: null, with: null, say: 'Thor!', reply: '', about: null },
    // Nobody but the player decides what a god answers.
    { do: 'talk_to', at: null, with: 'thor', say: 'Lord, my nets are empty.', reply: '', about: 'villager_Gorm', tellId: r.body.steps[1].tellId },
  ]);
  assert.equal(r.body.hail, 'Hail, Thunderer!');
  assert.equal(r.body.gasp, 'Thor keep us!');

  // The words are said to him. For ten minutes after, this one does not go over again: Thor is in sight, no more.
  await post('/npc/told', { ...me, tellId: r.body.steps[1].tellId, gameDay: 3 });
  answer = thinks({ steps: [{ ...STEP, do: 'talk_to', with: 'thor', say: 'One thing more.' }] });
  const again = await think({}, { people: ['villager_Aud', 'thor'] });
  assert.match(prompt(), /In sight, but you do not go over to them now:\n- thor: Thor himself/);
  assert.match(prompt(), /You spoke with Thor a short while ago\./);
  assert.match(prompt(), /I told Thor: "Lord, my nets are empty\."/);
  assert.deepEqual(again.body.steps.map((s) => s.do), ['watch']);
  // The newcomer is somebody else: the same villager may still go to them.
  answer = thinks();
  await think({}, { people: ['villager_Aud', '4242'] });
  assert.match(prompt(), /- the_newcomer: the newcomer\n/);
  assert.match(prompt(), /The newcomer is close by\./);
});

test('an old man from the road is a stranger, and a goddess is she', async () => {
  await think({}, { people: ['wanderer'], sees: ['hel'] });
  assert.match(prompt(), /- wanderer: an old wanderer in a dark blue cloak and a broad hat, with one eye\. A stranger: you do not know who he is\n/);
  assert.match(prompt(), /- hel: Hel herself, the goddess, in her own shape\. No human: you know at once who she is/);
  assert.equal(/odin/i.test(prompt()), false);
  assert.match(prompt(), /The old man is close by\./);
  assert.equal(/is here among you/.test(prompt()), false);
});

test('kneeling, running and striking are for a game that can show them', async () => {
  const steps = [{ ...STEP, do: 'attack', with: 'the_newcomer', say: 'Murderer!' }, { ...STEP, do: 'flee', at: 'boathouse' }, { ...STEP, do: 'kneel' }];
  answer = thinks({ steps });
  const modern = await think({}, { people: ['villager_Aud', '4242'] });
  assert.deepEqual(modern.body.steps, [
    { do: 'attack', at: null, with: '4242', say: 'Murderer!', reply: '', about: null },
    { do: 'flee', at: null, with: null, say: '', reply: '', about: null },
    { do: 'kneel', at: null, with: null, say: '', reply: '', about: null },
  ]);
  // Somebody in sight can be gone at too; somebody who is not there, or oneself, cannot.
  answer = thinks({ steps: [{ ...STEP, do: 'attack', with: 'thor' }, { ...STEP, do: 'attack', with: 'villager_Gorm' }, { ...STEP, do: 'attack', with: 'villager_Ketil' }] });
  const far = await think({}, { people: ['villager_Aud'], sees: ['thor'] });
  assert.deepEqual(far.body.steps.map((s) => [s.do, s.with]), [['attack', 'thor'], ['watch', null]]);
  // A game from before: the same thought is something it knows how to walk.
  answer = thinks({ steps });
  const old = await think({}, { people: ['villager_Aud', '4242'], eyes: false });
  assert.deepEqual(old.body.steps.map((s) => s.do), ['watch', 'hide', 'watch']);
  const tool = calls.at(-1).tools.find((t) => t.name === 'npc_think');
  assert.ok(tool.input_schema.required.includes('gasp'));
});

test('a killing in front of them lets somebody who has prayed today pray once more', async () => {
  const prayer = { pray_to: 'thor', pray_for: 'protection', prayer: 'Thor, keep the dead from my door.' };
  answer = thinks(prayer);
  assert.ok((await think()).body.prayer);
  assert.equal((await think()).body.prayer, null);
  assert.match(prompt(), /You have prayed today\./);
  assert.ok((await think({}, { sights: [LIGHTNING] })).body.prayer);
  assert.equal((await think({}, { sights: [{ what: 'saw_deed', who: '4242', deed: 'shove', whom: 'villager_Aud' }] })).body.prayer, null);
});

test('one a god made knows that they are new, and so does the village', async () => {
  await post('/npc/register', villager('Ask', { job: 'farmer', personality: 'curious', faith: 'Odin above all', made_by: 'odin', made_day: 3 }));
  await think({ npcId: 'villager_Ask' });
  const own = calls.at(-1).system[1].text;
  assert.match(own, /You are Ask, a living person\.\n\nYou were never born\. Odin made you, on day 3: you stood up full-grown/);
  assert.match(own, /Never speak as if you had a past/);
  assert.match(own, /About you:\n- job: farmer\n- personality: curious\n- faith: Odin above all$/);
  assert.match(prompt(), /It is day 3, .*\nYou were made today\. This is the first day of your life/);
  await think({ npcId: 'villager_Ask' }, { gameDay: 4 });
  assert.match(prompt(), /You were made yesterday\. This is the second day of your life\./);
  answer = { npc_act: { say: 'I woke by the well.', action: 'none', target: 'nobody' } };
  await say('How long have you lived here?', 'self', 'villager_Ask', 12);
  assert.match(prompt(), /It is day 12\. You are at: well\.\nYou were made 9 days ago\. That is all the life you have had\./);
  assert.match(calls.at(-1).system[1].text, /You were never born/);
  // The shared part of the system text is the same for everybody, so Claude can reuse it.
  await say('Good day.');
  assert.deepEqual(calls.at(-1).system[0], calls.at(-2).system[0]);
  assert.equal(/never born/.test(calls.at(-1).system[1].text), false);
  assert.match(prompt(), /- Ask: farmer \(not born: Odin made them full-grown, on day 3\)\n/);
  assert.equal(/You were made/.test(prompt()), false);
  // The game does not save one a god made: unheard from for more than three game days, they are no longer listed among the living.
  await say('Good day.', 'self', 'villager_Ketil', 7);
  assert.match(prompt(), /- Ask: farmer \(not born/);
  await say('Good day.', 'self', 'villager_Ketil', 8);
  assert.equal(/- Ask: farmer/.test(prompt()), false);
  // Only a god makes people: any other word there is no more than a line on the sheet.
  await post('/npc/register', villager('Embla', { job: 'weaver', made_by: 'the_newcomer', made_day: 3 }));
  await think({ npcId: 'villager_Embla' });
  assert.equal(/never born/.test(calls.at(-1).system[1].text), false);
});

test('in a talk a villager has the last eight exchanges before them, not three', async () => {
  answer = { npc_act: { say: 'Aye.', action: 'none', target: 'nobody' }, write_memory: { event_type: 'promise_from', mood: 'curious', importance: 6, note: 'x'.repeat(260) } };
  for (let i = 1; i <= 10; i++) await say(`Line number ${i}.`);
  const sent = calls.at(-1).messages;
  assert.equal(sent.length, 17);
  assert.match(sent[0].content, /Line number 2\./);
  await post('/npc/end-conversation', { ...me, npcId: 'villager_Ketil', gameDay: 3 });
  assert.match(prompt(), /Line number 1\./);
  assert.equal((await rows('SELECT note FROM memories'))[0].note.length, 200);
});

// From the first live checks (24 Dec 2026): everybody knelt at a killing, a second deed was not answered,
// a cry named the dead man, and a talk with Thor was remembered as a talk with "a stranger".
test('a killing brings fear before awe, the newest deed is the one answered, and a cry names nobody', async () => {
  answer = thinks({ gasp: 'Gorm! No, not Gorm!' });
  const r = await think({}, { sights: [LIGHTNING, { what: 'saw_deed', who: '4242', deed: 'piss_on', whom: 'villager_Aud' }], people: ['villager_Aud', 'thor'] });
  assert.match(prompt(), /The LAST thing in the list above is the newest/);
  assert.match(prompt(), /It was a shameful thing to do\./);
  assert.equal(/Fear comes before awe/.test(prompt()), false);
  assert.match(prompt(), /only the pious and those who hold this god dearest go down on their knees/);
  assert.equal(r.body.gasp, '');
  answer = thinks({ gasp: 'Gods keep us all!' });
  const one = await think({}, { sights: [LIGHTNING] });
  assert.match(prompt(), /Fear comes before awe: most people get away from it/);
  assert.equal(/The LAST thing in the list/.test(prompt()), false);
  assert.equal(one.body.gasp, 'Gods keep us all!');
});

test('a talk with a god is remembered as a talk with the god', async () => {
  answer = { npc_act: { say: 'Lord.', action: 'none', target: 'nobody' }, write_memory: { event_type: 'promise_from', mood: 'curious', importance: 8, note: 'Thor spoke to me at the well.' } };
  await say('I am watching over you.', 'thor');
  await post('/npc/end-conversation', { ...me, npcId: 'villager_Ketil', gameDay: 3 });
  assert.match(prompt(), /It was Thor himself, the god, in his own shape\..* you remember that you spoke with the god, by name\./);
  assert.equal(/as a claim/.test(prompt()), false);
  await say('I am the jarl.');
  await post('/npc/end-conversation', { ...me, npcId: 'villager_Ketil', gameDay: 3 });
  assert.match(prompt(), /Write what they claimed as a claim, never as a fact\./);
});

test('a villager can do a deed to one close by, in a game that can show it, and to nobody else', async () => {
  const ACT = { ...STEP, do: 'act', at: 'here', with: 'villager_Aud', say: 'Take it, you have earned it.', deed: 'give' };
  answer = thinks({ steps: [ACT, { ...ACT, with: 'thor', deed: 'shove' }, { ...ACT, with: 'villager_Gorm', deed: 'insult' }, { ...ACT, deed: 'kill' }] });
  const r = await think({}, { acts: true, people: ['villager_Aud', 'thor'] });
  assert.match(prompt(), /You can also DO something to one who is close by \(act, with a deed\)/);
  // Not at a god, not at one who is not there, and no deed that is not on the list: they stand and look, once.
  assert.deepEqual(r.body.steps, [
    { do: 'act', at: null, with: 'villager_Aud', say: 'Take it, you have earned it.', reply: '', about: null, deed: 'give' },
    { do: 'watch', at: null, with: null, say: 'Take it, you have earned it.', reply: '', about: null },
  ]);
  // A game that has not said it can show it never gets the step, and is not told about it.
  answer = thinks({ steps: [ACT] });
  const old = await think();
  assert.equal(/You can also DO something/.test(prompt()), false);
  assert.deepEqual(old.body.steps.map((s) => s.do), ['watch']);
  assert.equal((await think({}, { acts: 'yes' })).status, 400);
});

test('kin, friends and grudges are reasons of their own, and what one remembers of those close by comes to mind', async () => {
  await post('/npc/register', villager('Ketil', { job: 'smith', family: 'Helga the baker is your wife.', grudges: 'Leif hangs about your daughter.' }));
  for (let i = 0; i < 9; i++) await post('/npc/event', { ...me, npcId: 'villager_Ketil', eventType: 'helped_by', about: '4242', gameDay: 3 });
  await db.prepare("INSERT INTO memories (session_id, npc_id, about, event_type, mood, importance, note, game_day, created_at, source) VALUES ('s_4242', 'villager_Ketil', 'villager_Aud', 'done_to_me', 'angry', 3, 'It was done to me: Aud shoved me aside.', 1, 1, 'game')").run();
  await think();
  const system = JSON.stringify(calls.at(-1).system);
  assert.match(system, /- family: Helga the baker is your wife\./);
  assert.match(system, /Your family, friends and grudges above are your own life/);
  // A small old memory about the one who stands there wins over newer ones about somebody who does not.
  assert.match(prompt(), /Aud shoved me aside/);
  assert.match(prompt(), /News is old by the second telling|What just happened/);
  // One with no such lines is told nothing about them.
  await think({ npcId: 'villager_Aud' }, { people: ['villager_Ketil'] });
  assert.equal(/Your family, friends and grudges/.test(JSON.stringify(calls.at(-1).system)), false);
});

test('what is done to one of their own is another thing than what is done to somebody', async () => {
  await post('/npc/register', villager('Ketil', { job: 'smith', family: 'Aud is your wife.' }));
  const shove = { what: 'saw_deed', who: '4242', deed: 'shove', whom: 'villager_Aud' };
  await think({}, { acts: true, sights: [{ ...shove, dear: true }] });
  assert.match(prompt(), /shoved Aud[^\n]*\. Aud is one of your own\./);
  assert.match(prompt(), /It was done to one of YOUR OWN, and so it was done to you/);
  assert.match(prompt(), /act, with the deed shove or threaten, at the one who did it/);
  assert.match(prompt(), /An act carries your words with it/);
  const kept = await db.prepare("SELECT note, importance FROM memories WHERE npc_id = 'villager_Ketil' AND event_type = 'saw_deed'").first();
  assert.match(kept.note, /and that is one of my own/);
  // Without the mark it is the old line, and a killing of one's own is grief, not flight.
  await think({ npcId: 'villager_Aud' }, { people: ['villager_Ketil'], sights: [shove] });
  assert.equal(/one of YOUR OWN|one of your own\./.test(prompt()), false);
  await think({}, { sights: [{ what: 'saw_deed', who: 'thor', deed: 'kill', how: 'lightning', whom: 'villager_Aud', dear: true }] });
  assert.match(prompt(), /You do not run and you do not kneel\. Grief and rage come before fear/);
  assert.equal((await db.prepare("SELECT mood FROM memories WHERE npc_id = 'villager_Ketil' AND note LIKE '%killed%' ORDER BY id DESC").first())?.mood, 'sad');
  assert.equal((await think({}, { sights: [{ ...shove, dear: 'yes' }] })).status, 400);
});

test('a power nobody has worded is told with the game\'s own name and tip for it', async () => {
  const r = await think({}, { sights: [{ what: 'saw_deed', who: 'thor', deed: 'power', power: 'next_years_power', name: 'The <b>long</b> winter', tip: 'Snow lies {deep} over the valley\nfor a whole day.' }] });
  assert.equal(r.status, 200);
  assert.match(prompt(), /- You saw it with your own eyes, just now: Thor did something no human can do \(among the gods it is called "The blong\/b winter": "Snow lies deep over the valley for a whole day\."; those are their words for it, not what your eyes saw\)\./);
  assert.deepEqual(await rows('SELECT note, importance FROM memories'), [{ note: 'I saw it myself: Thor did something no human can do (the gods call it "The blong/b winter").', importance: 7 }]);
  // A power the backend has words for keeps them, whatever the game calls it.
  await think({}, { sights: [{ what: 'saw_deed', who: 'thor', deed: 'power', power: 'fair', name: 'Fair weather', tip: 'Ends your storm.' }] });
  assert.match(prompt(), /just now: Thor tore the clouds away with the hand, and the storm was gone\.\n/);
  // Names that are no words at all are left out; a tip that is too long is cut at a word.
  await think({}, { sights: [{ what: 'saw_deed', who: 'thor', deed: 'power', power: 'other_power', name: 7, tip: `${'word '.repeat(60)}end` }] });
  assert.match(prompt(), /it is called "(word ){43}word"; those are/);
});

test('one who ends what they began is seen to end it', async () => {
  await think({}, { sights: [{ what: 'saw_deed', who: 'thor', deed: 'power', power: 'storm', ended: true }] });
  assert.match(prompt(), /just now: Thor made an end of something that Thor began before, with no more than their will\. What it was: Thor raised clouds, rain and thunder over the whole valley out of a clear sky\. It is over now\./);
  assert.match((await rows('SELECT note FROM memories'))[0].note, /^I saw it myself: Thor made an end of something/);
});

test('every turn of the weather is told, and one at a god\'s will is a thing to pray over and to remember', async () => {
  const prayer = { pray_to: 'thor', pray_for: 'thanks', prayer: 'Red-beard, you took the storm away.' };
  answer = thinks(prayer);
  assert.ok((await think()).body.prayer);
  // by itself: told, and no more
  let r = await think({}, { weather: 'rain', sights: [{ what: 'sky_turned', from: 'clear', to: 'rain' }] });
  assert.equal(r.status, 200);
  assert.match(prompt(), /- The weather has turned, from a clear sky to rain\.\n/);
  assert.equal(/turning like that comes first/.test(prompt()), false);
  assert.equal(r.body.prayer, null);
  // all at once, and nobody seen
  r = await think({}, { weather: 'clear', sights: [{ what: 'sky_turned', from: 'storm', to: 'clear', sudden: true }] });
  assert.match(prompt(), /- The weather turned all at once, from storm to a clear sky, far faster than weather turns by itself\. Nothing you know of does that\. You did not see who or what made it so\./);
  assert.match(prompt(), /The weather turning like that comes first now\./);
  assert.equal(r.body.prayer, null);
  assert.equal((await rows('SELECT * FROM memories WHERE source = ?', 'game')).length, 0);
  // all at once, and they saw who
  r = await think({}, { weather: 'clear', sights: [{ what: 'sky_turned', who: 'thor', from: 'storm', to: 'clear', sudden: true }] });
  assert.match(prompt(), /You saw who did it: Thor\. The sky obeyed them before your eyes\./);
  assert.ok(r.body.prayer);
  assert.deepEqual(await rows('SELECT about, event_type, mood, importance, note FROM memories WHERE source = ?', 'game'), [
    { about: 'thor', event_type: 'saw_deed', mood: 'curious', importance: 8, note: 'I saw it myself: Thor willed it, and the weather turned all at once from storm to a clear sky.' },
  ]);
  // a weather this backend has no word for is left out, never refused
  r = await think({}, { sights: [{ what: 'sky_turned', from: 'clear', to: 'flood', sudden: true }, { what: 'sky_turned', from: 'rain', to: 'rain' }] });
  assert.equal(r.status, 200);
  assert.match(prompt(), /What just happened:\n- \(nothing out of the ordinary\)/);
  assert.equal((await think({}, { sights: [{ what: 'sky_turned', who: 'a b', from: 'clear', to: 'rain' }] })).status, 400);
});

test('what the weather does to the ground is told, and a flood is a thing to pray over', async () => {
  answer = thinks({ pray_to: 'thor', pray_for: 'protection', prayer: 'Thor, hold the river.' });
  assert.ok((await think()).body.prayer);
  let r = await think({}, { sights: [{ what: 'land_turned', how: 'deep_snow' }, { what: 'land_turned', how: 'puddles', gone: true }, { what: 'land_turned', how: 'lava' }] });
  assert.equal(r.status, 200);
  assert.match(prompt(), /- The snow lies deep now, to the knee and more\..*\n- The pools on the paths have dried up\.\n\n/);
  assert.equal(r.body.prayer, null);
  r = await think({}, { sights: [{ what: 'land_turned', how: 'flood' }] });
  assert.match(prompt(), /- Water has risen over the low meadows by the river: the valley floods\./);
  assert.ok(r.body.prayer);
  assert.equal((await rows('SELECT * FROM memories WHERE source = ?', 'game')).length, 0);
});

test('ground a god has marked is told in the game\'s own words for it', async () => {
  const r = await think({}, { sights: [{ what: 'hallowed_ground', who: 'thor', tip: 'Thor struck the earth here and it sank' }, { what: 'hallowed_ground', tip: 7 }] });
  assert.equal(r.status, 200);
  assert.match(prompt(), /What just happened:\n- You are at ground that a god has marked for good\. What is told of it: "Thor struck the earth here and it sank"\. People hold such ground holy.*\n\n/);
});

// ---------------------------------------------------------------------------
// Anything the game has can be noticed (Martin, 29 Dec 2026)
// ---------------------------------------------------------------------------

test('a thing noticed in passing rides on the thought, in the game\'s own words, and stays only when the game gives it a weight', async () => {
  const r = await think({}, { sights: [
    { what: 'noticed', who: 'villager_Aud', tip: 'Raising a new byre by the river, the frame is up and the roof is not' },
    { what: 'noticed', tip: 'A wedding in the yard: <b>Aud</b> and Gorm {joined} hands', weight: 6 },
    { what: 'noticed', tip: '' },
  ] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(prompt(), /- You notice, about Aud: "Raising a new byre by the river, the frame is up and the roof is not"/);
  assert.match(prompt(), /- You notice: "A wedding in the yard: bAud\/b and Gorm joined hands"/);
  const kept = await rows("SELECT about, event_type, importance, note FROM memories WHERE session_id = ? AND npc_id = 'villager_Ketil' AND note LIKE 'I saw it myself: %'", me.sessionId);
  assert.deepEqual(kept, [{ about: 'village', event_type: 'saw_deed', importance: 6, note: 'I saw it myself: A wedding in the yard: bAud/b and Gorm joined hands' }]);
});

test('a kind of sight this backend has no word for is left out, and the thought is still thought', async () => {
  const r = await think({}, { sights: [{ what: 'saw_something_new', who: 'villager_Aud' }, LIGHTNING] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(prompt(), /lightning/i);
  assert.doesNotMatch(prompt(), /saw_something_new/);
  assert.equal((await think({}, { sights: [{ what: 7 }] })).status, 400);
});

test('the one who finds a body is told how it looks', async () => {
  const r = await think({}, { sights: [{ what: 'found_body', who: 'villager_Aud', looks: 'charred' }, { what: 'found_body', who: 'villager_Aud', looks: 'purple' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(prompt(), /- You found Aud lying dead\. The body is charred black, as by fire or lightning\./);
  assert.match(prompt(), /- You found Aud lying dead\.\n/);
});

// A world's lore: an ordinary world is told the ordinary book, a True Sky God save ("..._sky") the sky book, and
// nothing of the one is ever told in the other. The lore is the ending of the world's id, so it cannot change.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { loreOf, SKY_WORLD_BOOK, skyBookIsWhole, SKY_WORDS, toSky, fromSky, toolsForSky, notOfThisWorld, answerForSky, SKY_GOD, SKY_PRAYED, SKY_NAME, skyFaithLines } from '../src/lore.js';
import { WORLD_BOOK } from '../src/world.js';
import { buildSystem } from '../src/lib.js';
import { POWERS } from '../src/powers.js';

const GAME_SECRET = 'test-game-secret';
const SCHEMA = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const PLAIN = { thought: 'The nets are torn.', mood: 'calm', steps: [{ do: 'work', at: 'boathouse', with: 'nobody', say: '', reply: '', about: 'nobody' }], pray_to: 'nobody', pray_for: 'nothing', prayer: '' };

let mf;
let db;
let calls = [];
let answer = () => null;

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'test-db-lore' },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'x', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', THINK_COOLDOWN_MS: '0', KEPT_SECONDS: '0', VOICE_COOLDOWN_MS: '0' },
    outboundService: async (request) => {
      const body = await request.json();
      calls.push(body);
      const name = body.tool_choice.name;
      const input = answer(name, body) || (name === 'npc_think' ? PLAIN : { say: 'Aye.', action: 'none', target: null, mood: 'calm', importance: 3, note: 'We spoke.' });
      return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name, input }], usage: { input_tokens: 700, output_tokens: 200 } });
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
  const text = await r.text();
  return { status: r.status, text, body: JSON.parse(text) };
};
const rows = async (q, ...binds) => (await db.prepare(q).bind(...binds).all()).results;

const plain = { sessionId: 's_4242_2', playerId: '4242' };
const sky = { sessionId: 's_4242_3_sky', playerId: '4242' };
const id = (name) => `villager_${name}`;
const register = (who, name, core = { job: 'net mender', personality: 'gruff but kind' }) => post('/npc/register', { ...who, npcId: id(name), name, kind: 'mortal', core });
const scene = (over = {}) => ({ place: 'the_well', places: ['the_well', 'market'], people: [], gameDay: 4, hour: 10, near: false, ...over });
const think = (who, name, over = {}) => post('/npc/think', { ...who, npcId: id(name), scene: scene(over) });
const talk = (who, name, message, extra = {}, sceneOver = {}) => post('/npc/message', { ...who, npcId: id(name), message, scene: { place: 'the_well', targets: ['player'], gameDay: 4, ...sceneOver }, ...extra });
// Everything one call to the AI carried, as one text.
const all = (call) => JSON.stringify([call.system, call.tools, call.messages]);
const ORDINARY_ONLY = ['Odin is for kings', 'Loki is clever and brings trouble', 'Heimdall keeps watch for the gods', 'There is one newcomer in the village'];
const SKY_ONLY = ['Odin fell in the war', 'Thor lived. He is king of the gods now', 'Loki and Heimdall are dead', 'the old word is jotun', 'Torstein the smith and his wife Asa had one child'];

beforeEach(async () => {
  calls = [];
  answer = () => null;
  for (const m of SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(/g)) await db.prepare(`DELETE FROM ${m[1]}`).run();
  for (const who of [plain, sky]) for (const name of ['Tomas', 'Ketil']) await register(who, name);
});

test('the lore is the ending of the world\'s id, and nothing else', () => {
  for (const id of ['s_4242_3_sky', 's_4242_1_sky', 's_4242_0_sky', 's_-1_0_sky', 'test_4242_2_sky', 'test_4242_0_sky']) assert.equal(loreOf(id), 'sky', id);
  for (const id of ['s_4242', 's_4242_3', 's_4242_0', 'test_4242_2', 's_test', 'sky', 'skye', 's_4242_3_sky_', 's_4242_skyx', 's_4242_3_SKY', '', null, undefined, 7]) assert.equal(loreOf(id), '', String(id));
});

test('the sky book is the ordinary book with the story\'s lines changed, and holds nothing of the other', () => {
  assert.equal(skyBookIsWhole, true, 'every change finds its one line in the ordinary book');
  for (const line of ORDINARY_ONLY) {
    assert.ok(WORLD_BOOK.includes(line), line);
    assert.ok(!SKY_WORLD_BOOK.includes(line), line);
  }
  for (const line of SKY_ONLY) {
    assert.ok(SKY_WORLD_BOOK.includes(line), line);
    assert.ok(!WORLD_BOOK.includes(line), line);
  }
  // What the two share stands in both, in the same place.
  for (const line of ['You live in Norway', 'There is no king in Norway now', 'The White Christ is a new god from the south', 'People have been vanishing at night', 'HOW TO BE A PERSON OF THIS WORLD']) {
    assert.ok(WORLD_BOOK.includes(line) && SKY_WORLD_BOOK.includes(line), line);
  }
  assert.ok(SKY_WORLD_BOOK.indexOf('Odin fell in the war') > SKY_WORLD_BOOK.indexOf('\nThe gods\n'));
  assert.ok(SKY_WORLD_BOOK.indexOf('lindworms') > SKY_WORLD_BOOK.indexOf('\nThe dark\n'));
  assert.ok(SKY_WORLD_BOOK.indexOf('lindworms') < SKY_WORLD_BOOK.indexOf('HOW TO BE A PERSON'));
  // No story secret: what nobody in the village knows is not in the book.
  for (const secret of ['Nidhogg', 'Vidblain', 'seal', 'son of Thor', "Thor's son", 'First']) assert.ok(!SKY_WORLD_BOOK.includes(secret), secret);
  // The shared part is the same to the letter for every character of one lore (so that Claude's copy of it holds).
  const a = buildSystem({ name: 'Tomas', kind: 'mortal', core: { role: 'warrior' } }, { lore: 'sky' });
  const b = buildSystem({ name: 'Aud', kind: 'vampire', core: {} }, { lore: 'sky' });
  assert.equal(a[0].text, b[0].text);
  assert.ok(a[0].text.includes(SKY_WORLD_BOOK));
  assert.ok(!/the[ _]newcomer/i.test(a[0].text + a[1].text));
  assert.ok(a[1].text.includes('Thor is your god, and you still raise a horn to Odin, who fell.'));
  // The sun: it burns the night folk there, and the old ones bear it for a while. Villagers have it as old people's talk.
  assert.ok(SKY_WORLD_BOOK.includes('that the sun burns them, so that such things are never seen by day'));
  assert.ok(!SKY_WORLD_BOOK.includes('the sun takes their strength') && WORLD_BOOK.includes('the sun takes their strength'));
  assert.ok(b[1].text.includes('The sun burns your kind.') && b[1].text.includes('several hundred winters') && !b[1].text.includes('The sun drains you'));
  assert.ok(buildSystem({ name: 'Aud', kind: 'vampire', core: {} }, {})[1].text.includes('The sun drains you hour by hour.'));
  assert.ok(!a[1].text.includes('The sun burns your kind'), 'a living villager is not told what the night folk know of themselves');
  // And an ordinary world's is what it always was.
  const c = buildSystem({ name: 'Tomas', kind: 'mortal', core: { role: 'warrior' } }, {});
  assert.ok(c[0].text.includes(WORLD_BOOK));
  assert.ok(c[1].text.includes('Odin and Thor are your gods.'));
  assert.ok(!c[0].text.includes('Torstein'));
});

test('every sentence the sky rewords is still there to be found in the ordinary prompts', () => {
  const src = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js') && f !== 'lore.js')
    .map((f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')).join('\n');
  for (const [from] of SKY_WORDS) assert.ok(src.includes(from), from);
  assert.equal(toSky('The newcomer struck the_newcomer, said the newcomer.'), "Torstein's child struck torsteins_child, said Torstein's child.");
  assert.equal(answerForSky('{"title":"The newcomer was outlawed","who":"4242"}'), '{"title":"Torstein\'s child was outlawed","who":"4242"}');
  assert.deepEqual(fromSky({ target: 'torsteins_child', say: "Torstein's child, sit.", steps: [{ with: "Torstein's child", about: 'torsteins_child' }], pray_to: 'odin' }),
    { target: 'the_newcomer', say: "Torstein's child, sit.", steps: [{ with: 'the_newcomer', about: 'the_newcomer' }], pray_to: 'nobody' });
  const tools = toolsForSky([{ name: 't', input_schema: { properties: { pray_to: { enum: ['nobody', 'thor', 'odin', 'frey', 'freyja', 'njord', 'heimdall', 'loki', 'white_christ'] }, mood: { enum: ['calm', 'odin'] }, who: { description: 'the newcomer' } } } }]);
  assert.deepEqual(tools[0].input_schema.properties.pray_to.enum, ['nobody', 'thor', 'frey', 'freyja', 'njord', 'white_christ', 'sky']);
  assert.deepEqual(tools[0].input_schema.properties.mood.enum, ['calm', 'odin'], 'only a list of gods is cut');
  assert.equal(tools[0].input_schema.properties.who.description, "Torstein's child");
});

test('a talk and a thought in a sky world carry the sky book, the sky\'s words and no fallen god', async () => {
  await talk(sky, 'Tomas', 'Good day.');
  await think(sky, 'Ketil', { people: ['4242'] });
  await talk(sky, 'Tomas', 'And again.');
  const mine = calls.filter((c) => ['npc_act', 'npc_think'].includes(c.tool_choice.name));
  assert.ok(mine.length >= 3);
  for (const call of calls) {
    const text = all(call);
    assert.ok(call.system[0].text.includes(SKY_WORLD_BOOK), call.tool_choice.name);
    for (const line of ORDINARY_ONLY) assert.ok(!text.includes(line), `${call.tool_choice.name}: ${line}`);
    assert.ok(!/the[ _]newcomer/i.test(text), `${call.tool_choice.name}: ${(text.match(/.{60}the[ _]newcomer.{40}/i) || [''])[0]}`);
    const thinkTool = call.tools.find((t) => t.name === 'npc_think');
    assert.deepEqual(thinkTool.input_schema.properties.pray_to.enum, ['nobody', 'thor', 'frey', 'freyja', 'njord', 'white_christ', 'sky']);
  }
  // The same letters every time, tools and book: what Claude keeps a copy of.
  assert.equal(JSON.stringify([mine[0].tools, mine[0].system[0]]), JSON.stringify([mine.at(-1).tools, mine.at(-1).system[0]]));
  assert.ok(mine[0].messages.at(-1).content.includes("The one speaking to you is Torstein's child."));
  assert.ok(mine.find((c) => c.tool_choice.name === 'npc_think').messages.at(-1).content.includes("torsteins_child: Torstein's child"));
});

test('the same talk and thought in an ordinary world are as they always were', async () => {
  await talk(plain, 'Tomas', 'Good day.');
  await think(plain, 'Ketil', { people: ['4242'] });
  for (const call of calls) {
    const text = all(call);
    assert.ok(call.system[0].text.includes(WORLD_BOOK));
    for (const line of SKY_ONLY) assert.ok(!text.includes(line), line);
    assert.ok(!text.includes('Torstein') && !text.includes('torsteins_child'));
    assert.ok(call.tools.find((t) => t.name === 'npc_think').input_schema.properties.pray_to.enum.includes('odin'));
    assert.ok(!call.tools.find((t) => t.name === 'npc_think').input_schema.properties.pray_to.enum.includes('sky'));
  }
  assert.ok(calls[0].messages.at(-1).content.includes('The one speaking to you is the newcomer.'));
});

test('what the AI answers about Torstein\'s child comes back to the game as the player', async () => {
  answer = (name) => (name === 'npc_act' ? { say: 'Come, child of Torstein.', action: 'follow', target: 'torsteins_child' } : null);
  const r = await talk(sky, 'Tomas', 'Walk with me.');
  assert.equal(r.status, 200);
  assert.equal(r.body.action, 'follow');
  assert.equal(r.body.target, 'player');
  // A thought that would pray to one who fell prays to nobody.
  answer = (name) => (name === 'npc_think' ? { ...PLAIN, pray_to: 'odin', pray_for: 'protection', prayer: 'One-eye, hear me.' } : null);
  const t = await think(sky, 'Ketil');
  assert.equal(t.status, 200);
  assert.equal((await rows('SELECT god FROM prayers WHERE session_id = ?', sky.sessionId)).length, 0);
  // In an ordinary world the same prayer is prayed.
  await think(plain, 'Ketil');
  assert.deepEqual(await rows('SELECT god FROM prayers WHERE session_id = ?', plain.sessionId), [{ god: 'odin' }]);
});

test('nobody who is not of a world can be met in it', async () => {
  // A sky world: Odin, Loki and Heimdall fell, and the two old men on the road are Odin and Heimdall.
  for (const who of ['odin', 'loki', 'heimdall', 'wanderer', 'rig', 'odin_voice']) {
    const r = await talk(sky, 'Tomas', 'I am here.', { speaker: who });
    assert.equal(r.status, 400, who);
    assert.match(r.body.detail, /not of this world/);
  }
  assert.equal((await think(sky, 'Ketil', { people: ['loki'] })).status, 400);
  assert.equal((await think(sky, 'Ketil', { sights: [{ what: 'saw_deed', deed: 'power', who: 'odin', power: 'gungnir' }] })).status, 400);
  assert.equal((await post('/god/voice', { ...sky, god: 'heimdall', how: 'mind', to: 'all', words: 'Hear me.', gameDay: 4 })).status, 400);
  assert.equal((await register(sky, 'Ask', { made_by: 'odin', made_day: 3 })).status, 400);
  assert.equal(calls.length, 0, 'none of it reached the AI');
  // What a player types is never looked at: a villager can be asked about Odin.
  assert.equal((await talk(sky, 'Tomas', 'odin')).status, 200);
  // Thor, Freyja and Hel live, and are met as before.
  assert.equal((await talk(sky, 'Tomas', 'I am Thor.', { speaker: 'thor' })).status, 200);
  assert.equal((await post('/god/voice', { ...sky, god: 'thor', how: 'mind', to: [id('Tomas')], words: 'Come to the well.', gameDay: 4 })).body.told, 1);
  // An ordinary world: nobody there is the sky god, and everybody else is who they were.
  calls = [];
  assert.equal((await talk(plain, 'Tomas', 'I am here.', { speaker: 'sky' })).status, 400);
  assert.equal((await talk(plain, 'Tomas', 'Hear me.', { speaker: 'sky_voice' })).status, 400);
  assert.equal((await think(plain, 'Ketil', { people: ['sky'] })).status, 400);
  assert.equal((await post('/god/voice', { ...plain, god: 'sky', how: 'mind', to: 'all', words: 'Hear me.', gameDay: 4 })).status, 400);
  assert.equal(calls.length, 0);
  for (const who of ['odin', 'loki', 'heimdall', 'wanderer', 'rig']) assert.equal((await talk(plain, 'Tomas', 'I am here.', { speaker: who })).status, 200, who);
  // Every god who can speak face to face can answer from afar too.
  for (const who of ['thor_voice', 'hel_voice', 'vidar_voice', 'bragi_voice']) assert.equal((await talk(plain, 'Ketil', 'Hear me.', { speaker: who })).status, 200, who);
  assert.ok(calls.at(-1).messages.at(-1).content.includes('Bragi, to whom you prayed, speaks inside your head'));
  assert.equal(notOfThisWorld({ sessionId: 'x', message: 'sky', core: { faith: 'odin' }, scene: { place: 'sky' } }, ''), null);
  assert.equal(notOfThisWorld({ scene: { sights: [{ who: 'thor', whom: 'rig' }] } }, 'sky'), 'rig');
});

test('the sky god: the player in the shape of a god, whose name all know and each uses as their bond makes natural', async () => {
  const r = await talk(sky, 'Tomas', 'Do you know me?', { speaker: 'sky' }, { people: ['sky'] });
  assert.equal(r.status, 200);
  const said = calls.find((c) => c.tool_choice.name === 'npc_act').messages.at(-1).content;
  assert.ok(said.includes(SKY_GOD.speaker), said.slice(0, 400));
  assert.ok(said.includes('daylight about the head'));
  assert.ok(said.includes(`their name is ${SKY_NAME}`) && said.includes('of the weather') && said.includes('as your bond to them makes natural') && said.includes('"Sky" is no name'));
  assert.ok(calls[0].system[0].text.includes('An id from a list is never a name'));
  // What was said to the god shape is remembered about the god shape, apart from the child they knew.
  await post('/npc/end-conversation', { ...sky, npcId: id('Tomas'), gameDay: 4, speaker: 'sky' });
  // Their voice from afar (an answer to a prayer): nobody stands there.
  calls = [];
  const far = await talk(sky, 'Ketil', 'I heard you.', { speaker: 'sky_voice' });
  assert.equal(far.status, 200);
  const heard = calls.find((c) => c.tool_choice.name === 'npc_act').messages.at(-1).content;
  assert.ok(heard.includes(SKY_GOD.voice) && heard.includes('Nobody stands before you') && heard.includes(`It is ${SKY_NAME}, god of the sky`), heard.slice(0, 500));
  assert.ok(!/the[ _]newcomer/i.test(all(calls[0])));
  assert.equal((await post('/npc/end-conversation', { ...sky, npcId: id('Ketil'), gameDay: 4, speaker: 'sky_voice' })).status, 200);
  // One who sees them stand there is told what they see, and what they did is told in the story's own words.
  calls = [];
  await think(sky, 'Ketil', { people: ['sky'], sights: [{ what: 'saw_deed', deed: 'power', who: 'sky', power: 'sky_thrumu' }] });
  const thought = calls.find((c) => c.tool_choice.name === 'npc_think').messages.at(-1).content;
  assert.ok(thought.includes(SKY_GOD.presence), thought.slice(0, 600));
  assert.ok(thought.includes(POWERS.sky_thrumu[2]), thought);
  assert.ok(!/the[ _]newcomer/i.test(all(calls[0])));
  // A god's voice from them is heard as theirs.
  const v = await post('/god/voice', { ...sky, god: 'sky', how: 'mind', to: [id('Ketil')], words: 'Come to the well.', gameDay: 4 });
  assert.equal(v.body.told, 1);
  assert.match((await rows('SELECT note FROM memories WHERE session_id = ? AND event_type = ?', sky.sessionId, 'god_voice'))[0].note, /^The voice of Torstein's child spoke inside my own head/);
});

test('what a sky world is answered says Torstein\'s child, and an ordinary world the newcomer', async () => {
  for (const who of [plain, sky]) {
    assert.equal((await post('/world/event', { ...who, kind: 'uproar', title: 'Uproar', text: 'The newcomer struck a man by the well, and many saw it.', weight: 8, gameDay: 2 })).status, 200);
  }
  const a = await post('/world/history', plain);
  const b = await post('/world/history', sky);
  assert.equal(a.body.events[0].text, 'The newcomer struck a man by the well, and many saw it.');
  assert.equal(b.body.events[0].text, "Torstein's child struck a man by the well, and many saw it.");
});

// The sky god is a new god: nobody believes at the start, and the game keeps how far each villager has come to believe.
test('one who believes in the sky god may pray to him, and nobody else does', async () => {
  const toSkyGod = (name) => (name === 'npc_think' ? { ...PLAIN, pray_to: 'sky', pray_for: 'protection', prayer: 'You who carry the daylight, keep my boat.' } : null);
  const lastThought = () => calls.filter((c) => c.tool_choice.name === 'npc_think').at(-1).messages.at(-1).content;
  const prayed = (who) => rows('SELECT npc_id, god, kind FROM prayers WHERE session_id = ? ORDER BY id', who.sessionId);
  answer = toSkyGod;

  // No word from the game, or too little faith: the thought says nothing of believing, and the prayer is not prayed.
  await think(sky, 'Tomas');
  assert.ok(!lastThought().includes(SKY_PRAYED.name) && !lastThought().includes('begun to wonder'));
  await think(sky, 'Tomas', { faith: { sky: 10 } });
  assert.ok(!lastThought().includes(SKY_PRAYED.name) && !lastThought().includes('begun to wonder'));
  // One who wonders is told so, and does not pray to him.
  await think(sky, 'Tomas', { faith: { sky: 35 } });
  assert.ok(lastThought().includes(skyFaithLines(35)[0]));
  assert.ok(lastThought().includes('you do not pray to them') && !lastThought().includes('pray_to "sky"'));
  assert.deepEqual(await prayed(sky), []);

  // One who believes is told so, and how to pray to him. The prayer is kept under his key.
  const t = await think(sky, 'Ketil', { faith: { sky: 50 } });
  assert.equal(t.status, 200);
  assert.ok(lastThought().includes(skyFaithLines(50)[0]) && lastThought().includes('pray_to "sky"') && lastThought().includes(`is a god: ${SKY_NAME}, god of the sky`));
  assert.equal(t.body.prayer.god, 'sky');
  assert.deepEqual(await prayed(sky), [{ npc_id: id('Ketil'), god: 'sky', kind: 'protection' }]);
  assert.notEqual(skyFaithLines(50)[0], skyFaithLines(80)[0]);
  assert.ok(skyFaithLines(90)[0].includes('whole heart'));
  // Only what a villager can know: the name that is told, and nothing of the story.
  for (const level of [35, 50, 90]) assert.ok(skyFaithLines(level)[0].includes(SKY_NAME) && !/vi[dð]bl[aá]inn|son of thor|seal/i.test(skyFaithLines(level)[0]));

  // He hears it on his list, and what he answers is remembered in words that name him as the believers do.
  const list = await post('/god/prayers', sky);
  assert.deepEqual(list.body.prayers.map((p) => [p.name, p.god]), [['Ketil', 'sky']]);
  const a = await post('/god/answer', { ...sky, prayerId: t.body.prayer.id, answer: 'granted', gameDay: 4 });
  assert.equal(a.body.answered, true);
  const mem = await rows("SELECT about, note FROM memories WHERE session_id = ? AND event_type = 'prayer_answered'", sky.sessionId);
  assert.deepEqual(mem, [{ about: 'sky', note: `I prayed to ${SKY_NAME} for protection, and it was given to me.` }]);
  // A prayer that still waits is told in the next thought, by the same name.
  answer = (name) => (name === 'npc_think' ? { ...PLAIN, pray_to: 'sky', pray_for: 'healing', prayer: 'Mend my hand.' } : null);
  await think(sky, 'Tomas', { faith: { sky: 85 }, gameDay: 5 });
  answer = () => null;
  await think(sky, 'Tomas', { faith: { sky: 85 }, gameDay: 5 });
  assert.ok(lastThought().includes(`On day 5 you prayed to ${SKY_NAME} for healing`), lastThought().slice(-900));
  assert.ok(!/the[ _]newcomer/i.test(lastThought()));

  // In an ordinary world there is no such god: the same faith is as if never sent, and the prayer is not prayed.
  answer = toSkyGod;
  const o = await think(plain, 'Ketil', { faith: { sky: 100 } });
  assert.equal(o.status, 200);
  assert.equal(o.body.prayer, null);
  assert.ok(!lastThought().includes(SKY_NAME) && !lastThought().includes('Torstein') && !lastThought().includes('pray_to "sky"'));
  assert.deepEqual(await prayed(plain), []);

  // A faith that is not a number from 0 to 100 is refused.
  for (const bad of [{ sky: 101 }, { sky: -1 }, { sky: 'much' }, { sky: 4.5 }, 'sky', 7]) {
    assert.equal((await think(sky, 'Tomas', { faith: bad })).status, 400, JSON.stringify(bad));
  }
  // A god this backend keeps no such faith for is left out, not refused.
  assert.equal((await think(sky, 'Tomas', { faith: { frost: 40 }, gameDay: 6 })).status, 200);
});

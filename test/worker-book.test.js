// The world's book, end to end: a keeper (skald, chronicler, seer) writes one
// page on a morning with something to tell, only from the game's own
// happenings and what they saw, and the game can fetch the pages.
// The real Worker, a real local database, and a fake Claude.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { pageDue, sanitizePage, partOf, keeperOf } from '../src/book.js';

const GAME_SECRET = 'test-game-secret';
const USAGE = { input_tokens: 700, cache_read_input_tokens: 3000, output_tokens: 200 };

let mf;
let db;
let calls;
let answer;

const STEP = { do: 'work', at: 'boathouse', with: 'nobody', say: '', reply: '', about: 'nobody', deed: 'none' };
const PLAIN = { thought: 'The nets are torn.', mood: 'calm', steps: [STEP], pray_to: 'nobody', pray_for: 'nothing', prayer: '', hail: '', gasp: '', if_i_bump: '', if_bumped: '' };

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'book' },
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
// A page is written after the thought's answer has gone out. So a thought here is over only when the backend has been
// quiet for a while: no page begun and not finished, and no new call to Claude for 400 ms.
const settle = async () => {
  let last = -1;
  let quiet = 0;
  for (let i = 0; i < 500 && quiet < 20; i++) {
    await new Promise((r) => setTimeout(r, 20));
    const begun = (await db.prepare("SELECT COUNT(*) AS n FROM pages WHERE text = ''").first()).n;
    quiet = begun === 0 && calls.length === last ? quiet + 1 : 0;
    last = calls.length;
  }
};
const think = async (npcId, scene = {}) => {
  const answered = await post('/npc/think', {
    ...me, npcId,
    scene: { place: 'well', places: ['well', 'boathouse', 'home'], people: [], gameDay: 3, hour: 12, near: true, eyes: true, acts: true, gatherings: true, ...scene },
  });
  await settle();
  return answered;
};
const prompt = () => calls.at(-1).messages.at(-1).content;
const remember = (who, about, mood, importance, gameDay = 3) => db.prepare(
  "INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES ('s_4242', ?, 'game', ?, 'saw_deed', ?, ?, 'I saw it myself.', ?, 1)",
).bind(`villager_${who}`, about, mood, importance, gameDay).run();

beforeEach(async () => {
  calls = [];
  answer = { npc_think: PLAIN, npc_act: { say: 'Aye.', action: 'none', target: 'none', mood: 'calm' } };
  for (const t of ['sessions', 'npcs', 'turns', 'memories', 'rate_limits', 'security_log', 'minds', 'tellings', 'prayers', 'faith', 'talks', 'spend', 'beliefs', 'nights', 'gatherings', 'pages', 'story', 'gone', 'happenings']) await db.prepare(`DELETE FROM ${t}`).run();
  for (const n of ['Ketil', 'Aud', 'Gorm', 'Tove']) await post('/npc/register', villager(n, { job: 'farmer' }));
});

const rows = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;

const PAGE = { title: 'The Stranger at the Well', text: 'Blood on the well-stones,\nthe stranger struck Ketil.\nThe village remembers.\nThe thing shall weigh it.' };
const happen = (text, weight, gameDay = 2) => post('/world/event', { ...me, kind: 'uproar', title: 'Uproar', text, weight, gameDay });
const pageCalls = () => calls.filter((c) => c.tool_choice.name === 'npc_page');

test('a keeper writes a page from what has happened, once a day, and the game can read the book', async () => {
  await post('/npc/register', villager('Brage', { job: 'skald', keeper: 'skald' }));
  await post('/npc/register', villager('Ketil', { job: 'farmer' }));
  answer = { npc_think: PLAIN, npc_page: PAGE };

  // A quiet world: nothing to write.
  await think('villager_Brage');
  assert.equal(pageCalls().length, 0);
  assert.deepEqual((await post('/world/book', me)).body, { pages: [] });

  // Something heavy happens, and somebody tells him a secret in a talk: only the first may reach the page.
  await happen('A stranger struck a man by the well, and many saw it.', 8);
  await happen('A hen was lost.', 2);
  await db.prepare("INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES ('s_4242', 'villager_Brage', 'chat', '4242', 'promise', 'curious', 9, 'SECRET-FROM-A-TALK', 2, 1)").run();
  await db.prepare("INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES ('s_4242', 'villager_Brage', 'game', '4242', 'saw_deed', 'angry', 7, 'I saw the newcomer strike Ketil.', 2, 1)").run();
  await think('villager_Brage');
  assert.equal(pageCalls().length, 1);
  const asked = pageCalls()[0];
  const said = asked.messages.at(-1).content;
  assert.match(said, /A stranger struck a man by the well/);
  assert.match(said, /A hen was lost/);
  assert.match(said, /I saw the newcomer strike Ketil\. \(about the newcomer\)/);
  assert.match(said, /Make a verse of it, as a skald does/);
  assert.doesNotMatch(said, /SECRET-FROM-A-TALK/);
  assert.doesNotMatch(said, /4242/);
  assert.match(asked.system.map((b) => b.text).join('\n'), /You are the skald here/);
  // He was only where his own list says, and the newcomer is neither he nor she.
  assert.match(said, /put neither yourself nor anybody else at a thing, a burial or a deed unless it is written there/);
  assert.match(said, /is "they", never "he" or "she"/);

  let book = (await post('/world/book', me)).body.pages;
  assert.deepEqual(book, [{ id: book[0].id, part: 'present', keeper: 'skald', by: 'Brage', title: PAGE.title, text: PAGE.text, gameDay: 3 }]);

  // Not twice the same day, and not the day after when nothing new has happened.
  await think('villager_Brage');
  await think('villager_Brage', { gameDay: 4 });
  assert.equal(pageCalls().length, 1);
  // One who is no keeper never writes.
  await happen('The jarl rode north with ten men.', 7, 4);
  await think('villager_Ketil', { gameDay: 5 });
  assert.equal(pageCalls().length, 1);
  // The next page is written from what is new, and he is reminded of his own earlier page.
  await think('villager_Brage', { gameDay: 5 });
  assert.equal(pageCalls().length, 2);
  const second = pageCalls()[1].messages.at(-1).content;
  assert.match(second, /The jarl rode north/);
  assert.doesNotMatch(second, /A stranger struck a man/);
  assert.match(second, /Your own earlier pages: "The Stranger at the Well"/);
  assert.equal((await post('/world/book', me)).body.pages.length, 2);

  const talkPrompt = () => calls.filter((c) => c.tool_choice.name === 'npc_act').at(-1).messages.at(-1).content;
  // Asked in a talk, he knows his newest verse by heart; one who is no keeper is told of no page.
  answer.npc_page = { title: 'The Jarl Rides North', text: 'Ten men rode north,\nthe jarl before them.\nThe hall stands empty,\nthe hearth burns low.' };
  await post('/npc/message', { ...me, npcId: 'villager_Brage', message: 'Do you have a verse?', scene: { place: 'well', targets: ['player'], gameDay: 5 } });
  assert.match(talkPrompt(), /- The verse I made last, on day 5, called "The Stranger at the Well" \(my own work: I know it by heart, and when somebody asks for it I say a line or two of it/);
  assert.match(talkPrompt(), / {2}Blood on the well-stones,\n {2}the stranger struck Ketil\./);
  await post('/npc/message', { ...me, npcId: 'villager_Ketil', message: 'Do you have a verse?', scene: { place: 'well', targets: ['player'], gameDay: 5 } });
  assert.doesNotMatch(talkPrompt(), /I know it by heart/);

  // Another player cannot read this world's book, and the book outlives the session.
  assert.equal((await post('/world/book', { sessionId: 's_4242', playerId: '999' })).status, 403);
  await post('/session/end', me);
  assert.equal((await rows("SELECT 1 FROM pages WHERE text != ''")).length, 2);
});

test('a seer writes the future, a story checkpoint is cause enough, and a bad page is torn out', async () => {
  await post('/npc/register', villager('Heid', { job: 'volva', keeper: 'seer' }));
  await post('/world/story', { ...me, checkpoint: 'first_blood', title: 'Blood has been drunk', knows: 'Something feeds in the valley at night.', gameDay: 2 });
  answer = { npc_think: PLAIN, npc_page: { title: 'x', text: 'no' } };
  await think('villager_Heid');
  assert.equal(pageCalls().length, 1);
  assert.match(pageCalls()[0].messages.at(-1).content, /Blood has been drunk\. Something feeds in the valley at night\./);
  assert.match(pageCalls()[0].messages.at(-1).content, /Say what may come of it, as a seer does/);
  assert.equal((await rows('SELECT 1 FROM pages')).length, 0);
  // The next morning it is written from the same days.
  answer = { npc_think: PLAIN, npc_page: { title: 'Red Moon Rising <b>', text: 'I see a red moon over the river, and a door that should stay shut. Unless the dead are honoured, more will follow.' } };
  await think('villager_Heid', { gameDay: 4 });
  const book = (await post('/world/book', me)).body.pages;
  assert.equal(book.length, 1);
  assert.equal(book[0].part, 'future');
  assert.equal(book[0].title, 'Red Moon Rising b');
});

test('the rules of the book', () => {
  assert.equal(pageDue({ today: 3, last: null, events: [{ weight: 5 }] }), false);
  assert.equal(pageDue({ today: 3, last: null, events: [{ weight: 6 }] }), true);
  assert.equal(pageDue({ today: 3, last: { gameDay: 3 }, events: [{ weight: 9 }] }), false);
  assert.equal(pageDue({ today: 3, last: null, story: [{ id: 1 }] }), true);
  assert.equal(partOf('seer'), 'future');
  assert.equal(partOf('chronicler'), 'present');
  assert.equal(keeperOf({ keeper: 'bard' }), null);
  assert.equal(sanitizePage({ title: 'T', text: 'long enough to be a page, surely' }), null);
  assert.equal(sanitizePage({ title: 'A title', text: 'x'.repeat(2000) }).text.length <= 700, true);
  assert.equal(sanitizePage({ title: 'A title', text: 'one line of a verse\n\n  another line of it  ' }).text, 'one line of a verse\nanother line of it');
});

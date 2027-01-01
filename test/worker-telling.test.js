// The telling at the end, end to end: the player's whole saga in three parts,
// told once by the skald from the game's own sentences, the world's happenings
// and the keepers' pages. The real Worker, a real local database, a fake Claude.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { TELLING, validateTellingRequest, sanitizeTelling, buildTellingContent } from '../src/telling.js';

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
    d1Databases: { DB: 'telling' },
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
const think = (npcId, scene = {}) => post('/npc/think', {
  ...me, npcId,
  scene: { place: 'well', places: ['well', 'boathouse', 'home'], people: [], gameDay: 3, hour: 12, near: true, eyes: true, acts: true, gatherings: true, ...scene },
});
const prompt = () => calls.at(-1).messages.at(-1).content;

beforeEach(async () => {
  calls = [];
  answer = { npc_think: PLAIN, npc_telling: SAGA };
  for (const t of ['sessions', 'npcs', 'turns', 'memories', 'rate_limits', 'security_log', 'minds', 'spend', 'pages', 'sagas', 'story', 'gone', 'happenings']) await db.prepare(`DELETE FROM ${t}`).run();
  await post('/npc/register', villager('Ketil', { job: 'farmer' }));
});

const SAGA = {
  title: 'The Saga of the Shut Door',
  origin: 'You came over the fell in a hard winter, with nothing but a knife and a name nobody knew. ' + 'x'.repeat(30),
  days: 'You kept the door shut when the dead man knocked, and the valley did not forget it.\n"Blood on the well-stones," the skald sang of you.',
  ending: 'It is foretold that a red moon will rise over the river. What you do then is not yet written. ' + 'x'.repeat(30),
};
const OWN = [
  { id: 'prologue', title: 'The Night It Began', kind: 'main', state: 'done', chapters: [{ id: 'p1', title: 'Home', told: 'You kept the door shut.', day: 0 }, { id: 'p2', title: 'Ahead', told: '', day: 0 }] },
  { id: 'toke', title: 'The Man in the Cave', kind: 'errand', state: 'done', chapters: [{ id: 't1', title: 'Toke', told: 'You carried bread to Old Toke <b>.', day: 2 }] },
];
const ask = (extra = {}) => post('/world/telling', { ...me, gameDay: 6, own: OWN, past: ['The Barrow on the Ridge'], ...extra });
const tellings = () => calls.filter((c) => c.tool_choice.name === 'npc_telling');

test('the skald tells the whole saga once, from the game\'s sentences, the happenings and the pages', async () => {
  await post('/npc/register', villager('Brage', { job: 'skald', keeper: 'skald' }));
  await post('/world/event', { ...me, kind: 'uproar', title: 'Uproar', text: 'A stranger struck a man by the well, and many saw it.', weight: 8, gameDay: 2 });
  await db.prepare("INSERT INTO pages (session_id, npc_id, keeper, part, title, text, game_day, created_at) VALUES ('s_4242', 'villager_Brage', 'skald', 'present', 'The Stranger at the Well', 'Blood on the well-stones,\nthe stranger struck Ketil.', 3, 1)").run();
  await db.prepare("INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES ('s_4242', 'villager_Ketil', 'chat', '4242', 'promise', 'curious', 9, 'SECRET-FROM-A-TALK', 3, 1)").run();

  const first = await ask();
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, {
    title: SAGA.title, by: 'Brage', gameDay: 6, again: false,
    parts: [
      { part: 'past', title: 'How it began', text: SAGA.origin },
      { part: 'present', title: 'The days in the valley', text: SAGA.days },
      { part: 'future', title: 'What came of it', text: SAGA.ending },
    ],
  });
  assert.equal(tellings().length, 1);
  const asked = tellings()[0];
  const said = asked.messages.at(-1).content;
  assert.equal(asked.max_tokens, TELLING.room);
  assert.match(asked.system.map((b) => b.text).join('\n'), /You are the skald here/);
  assert.match(said, /- The Night It Began \(main, done\):\n {2}- day 0: You kept the door shut\./);
  assert.match(said, /day 2: You carried bread to Old Toke b\./);            // (cleaned, not refused)
  assert.doesNotMatch(said, /Ahead/);                                         // (a chapter with nothing told is left out)
  assert.match(said, /Old lore they came to know on the way: "The Barrow on the Ridge"/);
  assert.match(said, /day 2: A stranger struck a man by the well/);
  assert.match(said, /a verse by Brage, "The Stranger at the Well":\n {2}Blood on the well-stones,/);
  assert.match(said, /speaking to them as "you"/);
  assert.doesNotMatch(said, /SECRET-FROM-A-TALK/);
  assert.doesNotMatch(said, /4242/);

  // Asked again the same day, or an earlier one: the same telling, and nothing is paid.
  const second = await ask();
  assert.equal(second.body.again, true);
  assert.equal(second.body.title, SAGA.title);
  assert.equal(tellings().length, 1);
  // A later day the book has grown: it is told anew.
  answer.npc_telling = { ...SAGA, title: 'The Saga, Told Again' };
  assert.equal((await ask({ gameDay: 9 })).body.title, 'The Saga, Told Again');
  assert.equal(tellings().length, 2);
  assert.deepEqual((await db.prepare("SELECT purpose, calls FROM spend WHERE purpose = 'telling'").all()).results, [{ purpose: 'telling', calls: 2 }]);

  // Another player cannot have this world's saga told, and the telling outlives the session.
  assert.equal((await post('/world/telling', { sessionId: 's_4242', playerId: '999', gameDay: 9, own: OWN })).status, 403);
  await post('/session/end', me);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM sagas').first()).n, 2);
});

test('a world without a skald is told by a nameless one; a bad answer is asked for once more and never kept; three new a day', async () => {
  const first = await ask({ own: [], past: [] });
  assert.equal(first.status, 200);
  assert.equal(first.body.by, '');
  assert.match(tellings()[0].messages.at(-1).content, /nothing is written of their own deeds/);

  // One bad answer: the backend asks once more by itself, and the game gets its telling.
  const good = answer.npc_telling;
  let bad = 1;
  Object.defineProperty(answer, 'npc_telling', { configurable: true, get: () => (bad-- > 0 ? { title: 'x', origin: 'no', days: 'no', ending: 'no' } : good) });
  const second = await ask({ gameDay: 7 });
  assert.equal(second.status, 200);
  assert.equal(second.body.again, false);
  assert.equal(tellings().length, 3);
  // Two bad answers: nothing is kept, and the try does not count as one of the day's tellings.
  bad = 2;
  const failed = await ask({ gameDay: 8 });
  assert.equal(failed.status, 502);
  assert.deepEqual(failed.body, { error: 'ai_unavailable', refused: ['title=1 origin=2 days=2 ending=2', 'title=1 origin=2 days=2 ending=2'] });
  assert.equal(tellings().length, 5);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM sagas').first()).n, 2);
  assert.equal((await ask({ gameDay: 8 })).body.again, false);
  // The fourth new one in a real day is not written: they get the newest they have.
  const fourth = await ask({ gameDay: 9 });
  assert.equal(fourth.body.again, true);
  assert.equal(fourth.body.gameDay, 8);
  assert.equal(tellings().length, 6);
});

test('the rules of the telling', () => {
  assert.equal(validateTellingRequest({ ...me, gameDay: 1, own: 'x' }).ok, false);
  assert.equal(validateTellingRequest({ ...me, own: [] }).ok, false);
  // A long sentence is cut, never refused; too many chapters lose the oldest errands first.
  const long = validateTellingRequest({ ...me, gameDay: 1, own: [{ title: 'A', kind: 'main', state: 'done', chapters: [{ told: 'y'.repeat(900), day: 1 }] }] });
  assert.equal(long.value.own[0].chapters[0].told.length, TELLING.sentence);
  const chapters = (n, tag) => Array.from({ length: n }, (_, i) => ({ told: `${tag} ${i}`, day: i }));
  const many = validateTellingRequest({ ...me, gameDay: 1, own: [
    { title: 'Errand', kind: 'side', state: 'done', chapters: chapters(30, 'e') },
    { title: 'Main', kind: 'main', state: 'open', chapters: chapters(110, 'm') },
  ] }).value.own;
  assert.equal(many[0].chapters.length, 10);
  assert.equal(many[0].chapters[0].told, 'e 20');
  assert.equal(many[1].chapters.length, 110);
  assert.equal(sanitizeTelling({ title: 'T <i>', origin: 'a'.repeat(50), days: 'b'.repeat(50), ending: 'c'.repeat(5000) }).ending.length <= TELLING.partChars, true);
  assert.equal(sanitizeTelling({ title: 'T', origin: 'a'.repeat(50), days: 'short', ending: 'c'.repeat(50) }), null);
  assert.match(buildTellingContent({ today: 3, view: 'hated' }), /At the end they are hated in the village\./);
});

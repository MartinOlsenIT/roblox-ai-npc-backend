// When the village comes together, end to end: the backend calls a burial, a
// feast or the thing when there is cause, the game says who came, and the
// thing's verdict is what those who stood there remember.
// The real Worker, a real local database, and a fake Claude.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { gatheringDue, verdictOf, stanceOf } from '../src/gatherings.js';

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
    d1Databases: { DB: 'gatherings' },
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
const remember = (who, about, mood, importance, gameDay = 3) => db.prepare(
  "INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES ('s_4242', ?, 'game', ?, 'saw_deed', ?, ?, 'I saw it myself.', ?, 1)",
).bind(`villager_${who}`, about, mood, importance, gameDay).run();

beforeEach(async () => {
  calls = [];
  answer = { npc_think: PLAIN, npc_act: { say: 'Aye.', action: 'none', target: 'none', mood: 'calm' } };
  for (const t of ['sessions', 'npcs', 'turns', 'memories', 'rate_limits', 'security_log', 'minds', 'tellings', 'prayers', 'faith', 'talks', 'spend', 'beliefs', 'nights', 'gatherings', 'gone', 'happenings']) await db.prepare(`DELETE FROM ${t}`).run();
  for (const n of ['Ketil', 'Aud', 'Gorm', 'Tove']) await post('/npc/register', villager(n, { job: 'farmer' }));
});

const rows = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;

test('a burial: the village is called together, and those who came remember it', async () => {
  assert.equal((await think('villager_Ketil')).body.gathering, null);
  await post('/npc/gone', { ...me, npcId: 'villager_Gorm', gameDay: 3 });
  let r = await think('villager_Ketil');
  assert.deepEqual({ kind: r.body.gathering.kind, about: r.body.gathering.about }, { kind: 'burial', about: 'villager_Gorm' });
  const id = r.body.gathering.id;
  assert.match(prompt(), /Gorm is in the ground, and people are gathering to see them off/);
  // Another villager's thought gets the same one, not a second.
  r = await think('villager_Aud', { gathering: true });
  assert.equal(r.body.gathering.id, id);
  assert.match(prompt(), /You stand with the others to see Gorm off/);
  assert.equal((await think('villager_Aud', { gathering: 'yes' })).status, 400);
  assert.equal((await think('villager_Aud', { gatherings: 'yes' })).status, 400);
  // A game that cannot hold gatherings is told of none.
  assert.equal((await think('villager_Aud', { gatherings: false })).body.gathering, null);
  assert.doesNotMatch(prompt(), /people are gathering/);
  // The game says who came. Somebody who is not a villager of this world does not count.
  const over = await post('/world/gathering', { ...me, id, gameDay: 3, present: ['villager_Ketil', 'villager_Aud', 'villager_Nobody'] });
  assert.deepEqual(over.body, { ok: true, kind: 'burial', about: 'villager_Gorm', present: 2, verdict: null, against: 0, for: 0 });
  const kept = await rows("SELECT npc_id, mood, note FROM memories WHERE event_type = 'gathering' ORDER BY npc_id");
  assert.deepEqual(kept.map((m) => m.npc_id), ['villager_Aud', 'villager_Ketil']);
  assert.match(kept[0].note, /I stood with the others when Gorm was seen off/);
  assert.equal((await rows("SELECT text FROM happenings"))[0].text, 'Gorm was laid in the ground, and the village came together to see them off.');
  // Told twice it changes nothing, and nobody is buried twice.
  assert.equal((await post('/world/gathering', { ...me, id, gameDay: 3, present: ['villager_Tove'] })).body.again, true);
  assert.equal((await rows("SELECT 1 FROM memories WHERE event_type = 'gathering'")).length, 2);
  assert.equal((await think('villager_Ketil')).body.gathering, null);
  assert.equal((await post('/world/gathering', { ...me, id: 999, gameDay: 3, present: [] })).status, 404);
  assert.equal((await post('/world/gathering', { ...me, id, gameDay: 3, present: 'all' })).status, 400);
});

test('the thing: a hated newcomer is judged by those who stand there, each from what they remember', async () => {
  for (const n of ['Ketil', 'Aud', 'Gorm']) { await remember(n, '4242', 'angry', 9); await remember(n, '4242', 'betrayed', 8); }
  let r = await think('villager_Tove', { people: ['4242'] });
  assert.equal(r.body.standing, 'hated');
  assert.equal(r.body.gathering.kind, 'thing');
  assert.equal(r.body.gathering.about, '4242');
  assert.match(prompt(), /A thing has been called: the village is to meet and judge the newcomer/);
  await think('villager_Ketil', { people: ['villager_Aud', '4242'], gathering: true });
  assert.match(prompt(), /You are at the thing\. The village has come together to judge the newcomer/);
  assert.equal(/4242/.test(prompt()), false);
  const over = await post('/world/gathering', { ...me, id: r.body.gathering.id, gameDay: 3, present: ['villager_Ketil', 'villager_Aud', 'villager_Gorm', 'villager_Tove'] });
  assert.deepEqual(over.body, { ok: true, kind: 'thing', about: '4242', present: 4, verdict: 'outlawed', against: 3, for: 0 });
  const mine = await rows("SELECT npc_id, mood, note FROM memories WHERE event_type = 'gathering' ORDER BY npc_id");
  assert.match(mine.find((m) => m.npc_id === 'villager_Ketil').note, /I was at the thing where the newcomer was outlawed\. I was among those who held against them\./);
  assert.match(mine.find((m) => m.npc_id === 'villager_Tove').note, /I had nothing to say against them myself\./);
  // Everybody knows the verdict afterwards, and no new thing is called the day after.
  r = await think('villager_Tove', { people: ['4242'], gameDay: 4 });
  assert.equal(r.body.gathering, null);
  const thought = calls.filter((c) => c.tool_choice.name === 'npc_think').at(-1).messages.at(-1).content;
  assert.match(thought, /The thing met on day 3 and outlawed the newcomer\. Nobody here owes them roof, food or greeting/);
  assert.match(thought, /The thing met and outlawed the newcomer/);
  // (and nobody says any longer that they must answer at the thing)
  assert.match(thought, /The thing has outlawed the newcomer: nobody owes them roof, food or greeting/);
  assert.doesNotMatch(thought, /must answer for it at the thing/);
  // Days later they are still hated, but nobody is judged twice for the same old deeds: only a wrong done since calls a new thing.
  assert.equal((await think('villager_Tove', { people: ['4242'], gameDay: 8 })).body.gathering, null);
  await db.prepare("INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES ('s_4242', 'villager_Tove', 'game', '4242', 'saw_deed', 'angry', 7, 'I saw it myself.', 8, ?)")
    .bind(Date.now() + 5).run();
  r = await think('villager_Tove', { people: ['4242'], gameDay: 8 });
  assert.equal(r.body.gathering.kind, 'thing');
});

test('a gathering nobody held is let go, and the rules', async () => {
  await post('/npc/gone', { ...me, npcId: 'villager_Gorm', gameDay: 3 });
  const r = await think('villager_Ketil');
  assert.equal(r.body.gathering.kind, 'burial');
  assert.equal((await think('villager_Ketil', { gameDay: 5 })).body.gathering, null);
  assert.equal((await rows('SELECT state FROM gatherings'))[0].state, 'over');

  const hated = { word: 'hated' };
  assert.deepEqual(gatheringDue({ standing: hated, visitor: '4242', today: 3 }), { kind: 'thing', about: '4242' });
  const judged = [{ kind: 'thing', about: '4242', gameDay: 3, at: 1000, state: 'over', verdict: 'fined' }];
  assert.equal(gatheringDue({ standing: hated, visitor: '4242', today: 9, past: judged, lastWrong: 900 }), null);
  assert.deepEqual(gatheringDue({ standing: hated, visitor: '4242', today: 9, past: judged, lastWrong: 1100 }), { kind: 'thing', about: '4242' });
  assert.equal(gatheringDue({ standing: hated, visitor: 'thor', today: 3 }), null);
  assert.equal(gatheringDue({ standing: hated, visitor: '4242', today: 4, past: [{ kind: 'thing', about: '4242', gameDay: 3 }] }), null);
  assert.deepEqual(gatheringDue({ standing: { word: 'loved' }, visitor: 'thor', today: 3 }), { kind: 'feast', about: 'thor' });
  assert.deepEqual(gatheringDue({ standing: hated, visitor: '4242', today: 3, gone: [{ npcId: 'villager_Gorm', gameDay: 3 }] }), { kind: 'burial', about: 'villager_Gorm' });
  assert.equal(gatheringDue({ standing: null, visitor: '4242', today: 9, gone: [{ npcId: 'villager_Gorm', gameDay: 3 }] }), null);
  assert.equal(verdictOf(['against', 'against', 'none']).verdict, 'fined');
  assert.equal(verdictOf(['against', 'against', 'against', 'for', 'for']).verdict, 'fined');
  assert.equal(verdictOf(['against', 'against', 'against', 'for', 'none']).verdict, 'outlawed');
  assert.equal(verdictOf(['for', 'none', 'against']).verdict, 'cleared');
  assert.equal(stanceOf([{ mood: 'angry', weight: 5 }, { mood: 'grateful', weight: 9 }]), 'for');
  assert.equal(stanceOf([]), 'none');
});

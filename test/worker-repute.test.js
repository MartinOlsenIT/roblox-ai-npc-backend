// The village's shared view of the one from outside, end to end: what many have
// seen adds up to a reputation that everybody is told, also one who saw nothing.
// The real Worker, a real local database, and a fake Claude.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { standingOf, reputeLines } from '../src/repute.js';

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
    d1Databases: { DB: 'repute' },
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
  scene: { place: 'well', places: ['well', 'boathouse', 'home'], people: [], gameDay: 3, hour: 12, near: true, eyes: true, acts: true, ...scene },
});
const prompt = () => calls.at(-1).messages.at(-1).content;
const remember = (who, about, mood, importance, gameDay = 3) => db.prepare(
  "INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES ('s_4242', ?, 'game', ?, 'saw_deed', ?, ?, 'I saw it myself.', ?, 1)",
).bind(`villager_${who}`, about, mood, importance, gameDay).run();

beforeEach(async () => {
  calls = [];
  answer = { npc_think: PLAIN, npc_act: { say: 'Aye.', action: 'none', target: 'none', mood: 'calm' } };
  for (const t of ['sessions', 'npcs', 'turns', 'memories', 'rate_limits', 'security_log', 'minds', 'tellings', 'prayers', 'faith', 'talks', 'spend', 'beliefs', 'nights']) await db.prepare(`DELETE FROM ${t}`).run();
  for (const n of ['Ketil', 'Aud', 'Gorm', 'Tove']) await post('/npc/register', villager(n, { job: 'farmer' }));
});

test('what many have seen becomes the talk of the village, and one who saw nothing has heard it', async () => {
  // Nothing yet: no talk.
  let r = await think('villager_Tove', { people: ['4242'] });
  assert.equal(r.body.standing, null);
  assert.equal(/stands in the village/.test(prompt()), false);
  // One villager's anger is not the village's.
  await remember('Ketil', '4242', 'angry', 8);
  assert.equal((await think('villager_Tove', { people: ['4242'] })).body.standing, null);
  // Three have seen the newcomer do wrong.
  await remember('Aud', '4242', 'angry', 8);
  await remember('Gorm', '4242', 'angry', 6);
  r = await think('villager_Tove', { people: ['4242'] });
  assert.equal(r.body.standing, 'ill');
  assert.match(prompt(), /How the newcomer stands in the village: People here have begun to speak ill of the newcomer/);
  assert.match(prompt(), /weighs more with you than talk/);
  assert.equal(/alone among several of you/.test(prompt()), false);
  // More of it, and a crowd: the village has turned.
  await remember('Ketil', '4242', 'angry', 9);
  await remember('Aud', '4242', 'betrayed', 9);
  await db.prepare("INSERT INTO beliefs (session_id, npc_id, about, belief, mood, game_day, updated_at) VALUES ('s_4242', 'villager_Gorm', '4242', 'I want him gone.', 'angry', 3, 1)").run();
  r = await think('villager_Tove', { people: ['4242', 'villager_Ketil', 'villager_Aud'] });
  assert.equal(r.body.standing, 'hated');
  assert.match(prompt(), /The village has turned against the newcomer/);
  assert.match(prompt(), /They are here now, alone among several of you\..*act, with the deed threaten or throw_at/);
  // Alone with them nobody makes a mob, and in a talk they only know how the talk goes.
  await think('villager_Tove', { people: ['4242'] });
  assert.equal(/alone among several of you/.test(prompt()), false);
  await post('/npc/message', { ...me, npcId: 'villager_Tove', message: 'Good day.', scene: { place: 'well', targets: ['player'], gameDay: 3 } });
  assert.match(prompt(), /The village has turned against the newcomer/);
  assert.equal(/4242/.test(prompt()), false);
  // What was done long ago is no longer talked about.
  assert.equal((await think('villager_Tove', { people: ['4242'], gameDay: 30 })).body.standing === 'hated', false);
});

test('a god who is feared is brought gifts, and nothing else is done to a god', async () => {
  for (const n of ['Ketil', 'Aud', 'Gorm']) await remember(n, 'thor', 'afraid', 10);
  answer.npc_think = { ...PLAIN, steps: [{ ...STEP, do: 'act', with: 'thor', deed: 'give', say: 'Take this, lord, and spare us.' }, { ...STEP, do: 'act', with: 'thor', deed: 'shove', say: 'Out of my way.' }] };
  const r = await think('villager_Tove', { people: ['thor', 'villager_Ketil'] });
  assert.equal(r.body.standing, 'feared');
  assert.match(prompt(), /People here are afraid of Thor/);
  assert.match(prompt(), /may bring them something to keep their favour \(act, with the deed give or feed\)/);
  assert.deepEqual(r.body.steps.map((s) => [s.do, s.deed || null, s.with || null]), [['act', 'give', 'thor'], ['watch', null, null]]);
  // The newcomer's standing is another matter than the god's.
  assert.equal((await think('villager_Tove', { people: ['4242'] })).body.standing, null);
});

test('the reckoning', () => {
  assert.equal(standingOf([], []), null);
  assert.equal(standingOf([{ mood: 'grateful', weight: 30, people: 1 }], []), null);
  assert.equal(standingOf([{ mood: 'grateful', weight: 14, people: 3 }], []).word, 'liked');
  assert.equal(standingOf([{ mood: 'grateful', weight: 50, people: 5 }, { mood: 'angry', weight: 5, people: 1 }], []).word, 'loved');
  assert.equal(standingOf([{ mood: 'afraid', weight: 20, people: 3 }], []).word, 'feared');
  assert.equal(standingOf([{ mood: 'afraid', weight: 45, people: 4 }, { mood: 'loyal', weight: 40, people: 4 }], []).word, 'awe');
  assert.equal(standingOf([{ mood: 'suspicious', weight: 30, people: 3 }], []).word, 'ill');
  assert.equal(standingOf([], [{ mood: 'betrayed', n: 6 }]).word, 'hated');
  assert.deepEqual(reputeLines(null, { who: 'Thor', id: 'thor' }), []);
  assert.match(reputeLines({ word: 'hated' }, { who: 'Thor', id: 'thor', here: true, crowd: 5 }).join('\n'), /Nobody raises a hand against a god/);
});

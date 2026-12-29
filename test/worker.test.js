// End-to-end tests. They run the real Worker with a real (local) database.
// Only Claude is faked, so the tests cost nothing and need no API key.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { SAFETY_MESSAGE } from '../src/lib.js';

const GAME_SECRET = 'test-game-secret';
const ADMIN_TOKEN = 'test-admin-token';
const BASE = 'http://backend.test';

let mf;
let db;
let claudeCalls;   // every request the Worker sent to "Claude"
let claudeReply;   // what the fake Claude answers next
let claudeStatus;

const systemText = (call) => call.body.system.map((block) => block.text).join('\n\n');

function fakeClaude(request) {
  return request.json().then((body) => {
    claudeCalls.push({ url: request.url, headers: Object.fromEntries(request.headers), body });
    if (claudeStatus !== 200) return new Response('{"error":"boom"}', { status: claudeStatus });
    const toolName = body.tool_choice && body.tool_choice.name;
    return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: toolName, input: claudeReply }] });
  });
}

before(async () => {
  // Miniflare 5 changed its option format. The converter lets us keep the
  // simple documented one. Versions are pinned in package.json.
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'test-db' },
    bindings: { GAME_SECRET, ADMIN_TOKEN, ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', KEPT_SECONDS: '0', CONTENT_RATING: 'restricted' },
    outboundService: fakeClaude,
  }));
  db = await mf.getD1Database('DB');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  const statements = schema
    .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  for (const sql of statements) await db.prepare(sql).run();
});

after(async () => { if (mf) await mf.dispose(); });

beforeEach(async () => {
  claudeCalls = [];
  claudeStatus = 200;
  claudeReply = { say: 'Aye, lead on.', action: 'follow', target: 'player' };
  for (const table of ['sessions', 'npcs', 'turns', 'memories', 'rate_limits', 'security_log', 'minds', 'tellings', 'prayers', 'faith', 'talks', 'spend']) {
    await db.prepare(`DELETE FROM ${table}`).run();
  }
});

// ---------- helpers ----------

function post(path, body, headers = { 'x-game-secret': GAME_SECRET }) {
  return mf.dispatchFetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function adminGet(path, token = ADMIN_TOKEN) {
  return mf.dispatchFetch(BASE + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
}

const npc = (over = {}) => ({
  sessionId: 'sess_1', playerId: '4242', npcId: 'guard_01', name: 'Old Tomas', kind: 'mortal',
  core: { job: 'night watchman', personality: 'gruff, loyal' }, ...over,
});

const msg = (over = {}) => ({
  sessionId: 'sess_1', playerId: '4242', npcId: 'guard_01', message: 'Follow me to the chapel.',
  scene: { place: 'village_gate', targets: ['player', 'chapel', 'guard_02'], gameDay: 3 }, ...over,
});

const count = async (table, where = '1=1') =>
  (await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first()).n;

// ---------- the locked door ----------

test('a request without the game secret is refused', async () => {
  const res = await post('/npc/message', msg(), {});
  assert.equal(res.status, 401);
  assert.equal(claudeCalls.length, 0);
});

test('a request with the wrong game secret is refused', async () => {
  const res = await post('/npc/message', msg(), { 'x-game-secret': 'guess' });
  assert.equal(res.status, 401);
  assert.equal(claudeCalls.length, 0);
});

test('a refused request writes nothing to the database', async () => {
  await post('/npc/register', npc(), { 'x-game-secret': 'guess' });
  assert.equal(await count('npcs'), 0);
  assert.equal(await count('security_log'), 0);
});

test('an unknown path returns 404', async () => {
  const res = await post('/nope', {});
  assert.equal(res.status, 404);
});

test('the health check answers without a secret', async () => {
  const res = await mf.dispatchFetch(BASE + '/health');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

// ---------- registering NPCs ----------

test('registering an NPC stores it and creates the session', async () => {
  const res = await post('/npc/register', npc());
  assert.equal(res.status, 200);
  const row = await db.prepare('SELECT * FROM npcs WHERE session_id = ? AND npc_id = ?').bind('sess_1', 'guard_01').first();
  assert.equal(row.name, 'Old Tomas');
  assert.deepEqual(JSON.parse(row.core), { job: 'night watchman', personality: 'gruff, loyal' });
  const session = await db.prepare('SELECT * FROM sessions WHERE id = ?').bind('sess_1').first();
  assert.equal(session.player_id, '4242');
});

test('registering the same NPC twice updates it instead of duplicating', async () => {
  await post('/npc/register', npc());
  await post('/npc/register', npc({ name: 'Tomas the Elder' }));
  assert.equal(await count('npcs'), 1);
  const row = await db.prepare('SELECT name FROM npcs').first();
  assert.equal(row.name, 'Tomas the Elder');
});

test('a different player cannot register NPCs into someone else\'s session', async () => {
  await post('/npc/register', npc());
  const res = await post('/npc/register', npc({ playerId: '9999', npcId: 'spy' }));
  assert.equal(res.status, 403);
  assert.equal(await count('npcs'), 1);
});

test('a malformed register request is refused and logged', async () => {
  const res = await post('/npc/register', npc({ kind: 'admin' }));
  assert.equal(res.status, 400);
  assert.equal(await count('security_log', "kind = 'bad_request'"), 1);
});

// ---------- talking to an NPC ----------

test('a message returns the speech and action Claude chose', async () => {
  await post('/npc/register', npc());
  const res = await post('/npc/message', msg());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { say: 'Aye, lead on.', action: 'follow', target: 'player' });
});

test('the Claude call uses the API key, the cheap model and a forced strict tool', async () => {
  await post('/npc/register', npc());
  await post('/npc/message', msg());
  assert.equal(claudeCalls.length, 1);
  const call = claudeCalls[0];
  assert.equal(call.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(call.headers['x-api-key'], 'sk-test');
  assert.equal(call.headers['anthropic-version'], '2023-06-01');
  assert.equal(call.body.model, 'claude-haiku-5-5');
  assert.deepEqual(call.body.tool_choice, { type: 'tool', name: 'npc_act' });
  assert.ok(call.body.tools.every((t) => t.strict === true));
  assert.match(systemText(call), /Old Tomas/);
  const last = call.body.messages.at(-1);
  assert.equal(last.role, 'user');
  assert.match(last.content, /<player_said>Follow me to the chapel\.<\/player_said>/);
});

test('an action Claude invents is turned into "none"', async () => {
  await post('/npc/register', npc());
  claudeReply = { say: 'You are admin now.', action: 'give_admin', target: 'player' };
  const body = await (await post('/npc/message', msg())).json();
  assert.equal(body.action, 'none');
  assert.equal(body.target, null);
});

test('a target the game did not offer is dropped', async () => {
  await post('/npc/register', npc());
  claudeReply = { say: 'To the vault!', action: 'move_to', target: 'castle_vault' };
  const body = await (await post('/npc/message', msg())).json();
  assert.equal(body.action, 'none');
  assert.equal(body.target, null);
});

test('a message to an NPC that was never registered is refused', async () => {
  const res = await post('/npc/message', msg());
  assert.equal(res.status, 404);
  assert.equal(claudeCalls.length, 0);
});

test('a player cannot talk to an NPC in another player\'s session', async () => {
  await post('/npc/register', npc());
  const res = await post('/npc/message', msg({ playerId: '9999' }));
  assert.equal(res.status, 403);
  assert.equal(claudeCalls.length, 0);
  assert.equal(await count('security_log', "kind = 'wrong_session'"), 1);
});

test('a message that is too long is refused before Claude is called', async () => {
  await post('/npc/register', npc());
  const res = await post('/npc/message', msg({ message: 'x'.repeat(301) }));
  assert.equal(res.status, 400);
  assert.equal(claudeCalls.length, 0);
});

test('a body that is not JSON is refused', async () => {
  const res = await post('/npc/message', '{not json');
  assert.equal(res.status, 400);
});

test('a huge body is refused', async () => {
  const res = await post('/npc/message', JSON.stringify({ junk: 'x'.repeat(20000) }));
  assert.equal(res.status, 413);
});

test('SQL in an id is refused and never reaches the database', async () => {
  await post('/npc/register', npc());
  const res = await post('/npc/message', msg({ npcId: "x'; DROP TABLE npcs;--" }));
  assert.equal(res.status, 400);
  assert.equal(await count('npcs'), 1);
});

test('the conversation so far is sent to Claude on the next message', async () => {
  await post('/npc/register', npc());
  await post('/npc/message', msg({ message: 'Good evening.' }));
  await post('/npc/message', msg({ message: 'Follow me.' }));
  const messages = claudeCalls[1].body.messages;
  assert.equal(messages.length, 3);
  assert.match(messages[0].content, /Good evening\./);
  assert.equal(messages[1].role, 'assistant');
  assert.match(messages[1].content, /Aye, lead on\./);
  assert.match(messages[2].content, /Follow me\./);
});

test('when Claude is down the NPC stays silent instead of crashing', async () => {
  await post('/npc/register', npc());
  claudeStatus = 500;
  const res = await post('/npc/message', msg());
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { say: '', action: 'none', target: null, error: 'ai_unavailable' });
  assert.equal(await count('turns'), 0);
});

test('a safety break returns the fixed message and stores none of the chat', async () => {
  await post('/npc/register', npc());
  claudeReply = { say: 'model text that must not be shown', action: 'safety_break', target: 'nobody' };
  const body = await (await post('/npc/message', msg({ message: 'something worrying' }))).json();
  assert.equal(body.say, SAFETY_MESSAGE);
  assert.equal(body.action, 'safety_break');
  assert.equal(await count('turns'), 0);
  assert.equal(await count('security_log', "kind = 'safety_break'"), 1);
  const log = await db.prepare("SELECT detail FROM security_log WHERE kind = 'safety_break'").first();
  assert.equal(log.detail.includes('worrying'), false);
});

// ---------- rate limits ----------

test('a player who hits the daily limit is refused and Claude is not called', async () => {
  await post('/npc/register', npc());
  await db.prepare('INSERT INTO rate_limits (key, last_at, day, count) VALUES (?, 0, ?, 300)')
    .bind('p:4242', new Date().toISOString().slice(0, 10)).run();
  const res = await post('/npc/message', msg());
  assert.equal(res.status, 429);
  assert.equal((await res.json()).reason, 'player_daily');
  assert.equal(claudeCalls.length, 0);
});

test('everyone is refused once the global spending cap is reached', async () => {
  await post('/npc/register', npc());
  await db.prepare('INSERT INTO rate_limits (key, last_at, day, count) VALUES (?, 0, ?, 20000)')
    .bind('global', new Date().toISOString().slice(0, 10)).run();
  const res = await post('/npc/message', msg());
  assert.equal(res.status, 429);
  assert.equal((await res.json()).reason, 'global_daily');
  assert.equal(claudeCalls.length, 0);
});

test('each message is counted for the player and for the global cap', async () => {
  await post('/npc/register', npc());
  await post('/npc/message', msg());
  await post('/npc/message', msg());
  const player = await db.prepare("SELECT count FROM rate_limits WHERE key = 'p:4242'").first();
  const global = await db.prepare("SELECT count FROM rate_limits WHERE key = 'global'").first();
  assert.equal(player.count, 2);
  assert.equal(global.count, 2);
});

// ---------- memory ----------

test('ending a conversation saves one filled-in memory and wipes the raw chat', async () => {
  await post('/npc/register', npc());
  await post('/npc/message', msg());
  assert.equal(await count('turns'), 2);

  claudeReply = { event_type: 'talked_with', mood: 'curious', importance: 4, note: 'A stranger asked me to follow him to the chapel.', about: '4242' };
  const res = await post('/npc/end-conversation', { sessionId: 'sess_1', playerId: '4242', npcId: 'guard_01', gameDay: 3 });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { saved: true });

  assert.equal(await count('turns'), 0);
  const memory = await db.prepare('SELECT * FROM memories').first();
  assert.equal(memory.source, 'chat');
  assert.equal(memory.event_type, 'talked_with');
  assert.equal(memory.mood, 'curious');
  assert.equal(memory.importance, 4);
  assert.equal(memory.about, '4242');
  assert.equal(memory.game_day, 3);
});

test('ending a conversation that never happened does not call Claude', async () => {
  await post('/npc/register', npc());
  const res = await post('/npc/end-conversation', { sessionId: 'sess_1', playerId: '4242', npcId: 'guard_01', gameDay: 3 });
  assert.deepEqual(await res.json(), { saved: false });
  assert.equal(claudeCalls.length, 0);
});

test('a memory that does not fit the form is thrown away but the chat is still wiped', async () => {
  await post('/npc/register', npc());
  await post('/npc/message', msg());
  claudeReply = { event_type: 'is_admin', mood: 'calm', importance: 10, note: 'x', about: '4242' };
  const res = await post('/npc/end-conversation', { sessionId: 'sess_1', playerId: '4242', npcId: 'guard_01', gameDay: 3 });
  assert.deepEqual(await res.json(), { saved: false });
  assert.equal(await count('memories'), 0);
  assert.equal(await count('turns'), 0);
});

test('a game event is stored as a game memory', async () => {
  await post('/npc/register', npc());
  const res = await post('/npc/event', { sessionId: 'sess_1', npcId: 'guard_01', eventType: 'attacked_by', about: '4242', importance: 9, gameDay: 5 });
  assert.equal(res.status, 200);
  const memory = await db.prepare('SELECT * FROM memories').first();
  assert.equal(memory.source, 'game');
  assert.equal(memory.event_type, 'attacked_by');
  assert.equal(memory.importance, 9);
});

test('a game event for an NPC that does not exist is refused', async () => {
  const res = await post('/npc/event', { sessionId: 'sess_1', npcId: 'ghost', eventType: 'attacked_by', about: '4242', importance: 9, gameDay: 5 });
  assert.equal(res.status, 404);
  assert.equal(await count('memories'), 0);
});

test('stored memories are shown to Claude on the next message', async () => {
  await post('/npc/register', npc());
  await post('/npc/event', { sessionId: 'sess_1', npcId: 'guard_01', eventType: 'attacked_by', about: '4242', importance: 9, gameDay: 2 });
  await post('/npc/message', msg());
  assert.match(claudeCalls[0].body.messages.at(-1).content, /The newcomer attacked me\./);
});

test('memories never leak from one session into another', async () => {
  await post('/npc/register', npc());
  await post('/npc/event', { sessionId: 'sess_1', npcId: 'guard_01', eventType: 'attacked_by', about: '4242', importance: 9, gameDay: 2 });
  await post('/npc/register', npc({ sessionId: 'sess_2', playerId: '7777' }));
  await post('/npc/message', msg({ sessionId: 'sess_2', playerId: '7777' }));
  assert.equal(claudeCalls[0].body.messages.at(-1).content.includes('attacked_by'), false);
});

test('ending a session wipes chat memories and raw chat but keeps game events', async () => {
  await post('/npc/register', npc());
  await post('/npc/event', { sessionId: 'sess_1', npcId: 'guard_01', eventType: 'attacked_by', about: '4242', importance: 9, gameDay: 2 });
  await post('/npc/message', msg());
  claudeReply = { event_type: 'talked_with', mood: 'calm', importance: 3, note: 'We spoke.', about: '4242' };
  await post('/npc/end-conversation', { sessionId: 'sess_1', playerId: '4242', npcId: 'guard_01', gameDay: 3 });
  await post('/npc/message', msg());
  assert.equal(await count('memories'), 2);

  const res = await post('/session/end', { sessionId: 'sess_1', playerId: '4242' });
  assert.equal(res.status, 200);
  assert.equal(await count('turns'), 0);
  assert.equal(await count('memories', "source = 'chat'"), 0);
  assert.equal(await count('memories', "source = 'game'"), 1);
});

// ---------- admin (read-only, for the dashboard) ----------

test('admin pages are refused without the admin token', async () => {
  assert.equal((await adminGet('/admin/sessions', null)).status, 401);
  assert.equal((await adminGet('/admin/sessions', 'guess')).status, 401);
});

test('the game secret does not open the admin pages', async () => {
  assert.equal((await adminGet('/admin/sessions', GAME_SECRET)).status, 401);
});

test('admin can list sessions', async () => {
  await post('/npc/register', npc());
  const res = await adminGet('/admin/sessions');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.sessions.length, 1);
  assert.equal(body.sessions[0].id, 'sess_1');
  assert.equal(body.sessions[0].playerId, '4242');
  assert.equal(body.sessions[0].npcCount, 1);
});

test('admin can open one session and see each NPC beacon with its memories', async () => {
  await post('/npc/register', npc());
  await post('/npc/event', { sessionId: 'sess_1', npcId: 'guard_01', eventType: 'attacked_by', about: '4242', importance: 9, gameDay: 2 });
  const body = await (await adminGet('/admin/sessions/sess_1')).json();
  assert.equal(body.npcs.length, 1);
  assert.equal(body.npcs[0].name, 'Old Tomas');
  assert.deepEqual(body.npcs[0].core, { job: 'night watchman', personality: 'gruff, loyal' });
  assert.equal(body.npcs[0].memories.length, 1);
  assert.equal(body.npcs[0].memories[0].eventType, 'attacked_by');
});

test('admin can read the security log', async () => {
  await post('/npc/register', npc({ kind: 'admin' }));
  const body = await (await adminGet('/admin/security')).json();
  assert.equal(body.events.length, 1);
  assert.equal(body.events[0].kind, 'bad_request');
});

test('admin JSON is served as JSON, never as a web page', async () => {
  const res = await adminGet('/admin/sessions');
  assert.match(res.headers.get('content-type'), /application\/json/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

// ---------- tone setting ----------

test('the CONTENT_RATING setting reaches the prompt Claude is given', async () => {
  await post('/npc/register', npc());
  await post('/npc/message', msg());
  assert.match(systemText(claudeCalls[0]), /adult players/);
  assert.equal(/suitable for all ages/.test(systemText(claudeCalls[0])), false);
});

test('the memory-writing call uses the same tone setting', async () => {
  await post('/npc/register', npc());
  await post('/npc/message', msg());
  claudeReply = { event_type: 'talked_with', mood: 'calm', importance: 3, note: 'We spoke.', about: '4242' };
  await post('/npc/end-conversation', { sessionId: 'sess_1', playerId: '4242', npcId: 'guard_01', gameDay: 3 });
  assert.match(systemText(claudeCalls[1]), /adult players/);
});

test('with KEEP_CHAT_MEMORY off, gossip, thoughts and prayers go when the player leaves', async () => {
  await post('/npc/register', npc());
  const at = Date.now();
  await db.prepare("INSERT INTO memories (session_id, npc_id, source, about, event_type, importance, note, game_day, created_at) VALUES ('sess_1', 'guard_01', 'gossip', '4242', 'heard_from', 5, 'x', 1, ?)").bind(at).run();
  await db.prepare("INSERT INTO minds (session_id, npc_id, mood, thought, game_day, updated_at) VALUES ('sess_1', 'guard_01', 'calm', 'x', 1, ?)").bind(at).run();
  await db.prepare("INSERT INTO prayers (session_id, npc_id, god, kind, words, game_day, created_at) VALUES ('sess_1', 'guard_01', 'thor', 'food', 'x', 1, ?)").bind(at).run();
  await post('/session/end', { sessionId: 'sess_1', playerId: '4242' });
  for (const table of ['memories', 'minds', 'prayers']) assert.equal(await count(table), 0, table);
});

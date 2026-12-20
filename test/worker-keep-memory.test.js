// The 18+ setting: KEEP_CHAT_MEMORY = "true". Chat memories must survive the
// player leaving and come back in the next session.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const GAME_SECRET = 'test-game-secret';
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const KEEP = process.env.TEST_KEEP_CHAT_MEMORY || 'true';

let mf;
let db;
let claudeCalls = [];
let claudeReply;

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: [
      { type: 'ESModule', path: SRC + 'index.js' },
      { type: 'ESModule', path: SRC + 'lib.js' },
    ],
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'test-db-keep' },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'x', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', KEEP_CHAT_MEMORY: KEEP },
    outboundService: async (request) => {
      const body = await request.json();
      claudeCalls.push(body);
      return Response.json({ content: [{ type: 'tool_use', name: body.tool_choice.name, input: claudeReply }] });
    },
  }));
  db = await mf.getD1Database('DB');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  const statements = schema
    .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  for (const sql of statements) await db.prepare(sql).run();
});

after(async () => { if (mf) await mf.dispose(); });

const post = (path, body) => mf.dispatchFetch('http://backend.test' + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-game-secret': GAME_SECRET },
  body: JSON.stringify(body),
});

const ids = { sessionId: 'sess_1', playerId: '4242', npcId: 'guard_01' };
const message = { ...ids, message: 'Good evening.', scene: { place: 'gate', targets: ['player'], gameDay: 3 } };

test('with KEEP_CHAT_MEMORY on, a chat memory survives the player leaving and returns next session', async () => {
  await post('/npc/register', { ...ids, name: 'Old Tomas', kind: 'mortal', core: { job: 'night watchman' } });

  claudeReply = { say: 'Evening.', action: 'none', target: 'nobody' };
  await post('/npc/message', message);
  claudeReply = { event_type: 'befriended', mood: 'happy', importance: 6, note: 'A polite stranger greeted me at the gate.', about: '4242' };
  await post('/npc/end-conversation', { ...ids, gameDay: 3 });

  const ended = await post('/session/end', { sessionId: 'sess_1', playerId: '4242' });
  assert.equal(ended.status, 200);

  const kept = await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE source = 'chat'").first();
  assert.equal(kept.n, 1);
  const rawChat = await db.prepare('SELECT COUNT(*) AS n FROM turns').first();
  assert.equal(rawChat.n, 0);

  // The player comes back another day.
  claudeCalls = [];
  claudeReply = { say: 'You again!', action: 'none', target: 'nobody' };
  await post('/npc/message', { ...message, scene: { ...message.scene, gameDay: 9 } });
  assert.match(claudeCalls[0].messages.at(-1).content, /befriended 4242/);
  assert.match(claudeCalls[0].messages.at(-1).content, /polite stranger/);
});

// NPC backend. Runs as a Cloudflare Worker.
//
//   Roblox server  --->  this Worker  --->  Claude
//                            |
//                            v
//                     D1 database (beacons, memories, security log)
//
// Rules this file enforces, in order, for every request from the game:
//   1. Wrong or missing game secret: refused, nothing stored, Claude not called.
//   2. Everything in the request is validated before it is used.
//   3. A player can only touch their own session.
//   4. Rate limits and the daily spending cap are checked before Claude is called.
//   5. Whatever Claude answers is checked again before it goes back to the game.
//
// All SQL uses "?" placeholders (bind), never text glued together, so player
// text can never become part of a database command.

import {
  LIMITS,
  safeEqual,
  validateId,
  validateRegisterRequest,
  validateMessageRequest,
  validateEventRequest,
  checkRate,
  sanitizeReply,
  sanitizeMemory,
  pickMemories,
  buildSystemPrompt,
  buildUserContent,
  npcActTool,
  memoryTool,
  readToolInput,
} from './lib.js';

const CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = 'claude-haiku-5-5';
const MAX_BODY_CHARS = 8000;
const TURNS_SENT_TO_CLAUDE = 6;   // short-term memory: last 3 exchanges
const TURNS_KEPT = 12;
const MEMORIES_SENT_TO_CLAUDE = 5;
const MEMORIES_CONSIDERED = 200;
const CLAUDE_TIMEOUT_MS = 15000;

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
const SILENT = { say: '', action: 'none', target: null };

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (error) {
      // Never send internal details to the caller.
      console.error('unhandled', error && error.stack ? error.stack : error);
      return json({ error: 'server_error' }, 500);
    }
  },
};

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

const GAME_ROUTES = {
  '/npc/register': handleRegister,
  '/npc/message': handleMessage,
  '/npc/end-conversation': handleEndConversation,
  '/npc/event': handleEvent,
  '/session/end': handleSessionEnd,
};

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/health') return json({ ok: true });

  if (path.startsWith('/admin/')) return routeAdmin(request, env, url);

  // Everything else is for the Roblox servers only.
  if (!safeEqual(request.headers.get('x-game-secret'), env.GAME_SECRET)) {
    // Deliberately not written to the database: a stranger hammering this
    // door must not be able to fill the log or use up the free write quota.
    console.warn('bad game secret', path);
    return json({ error: 'unauthorized' }, 401);
  }

  const handler = GAME_ROUTES[path];
  if (!handler) return json({ error: 'not_found' }, 404);
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  // Refuse an announced huge body before reading it into memory.
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_CHARS * 4) return json({ error: 'too_large' }, 413);
  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) return json({ error: 'too_large' }, 413);

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    await logSecurity(env, 'bad_request', `${path}: not JSON`);
    return json({ error: 'bad_request', detail: 'not JSON' }, 400);
  }

  return handler(env, body, path);
}

async function badRequest(env, path, error, body) {
  await logSecurity(env, 'bad_request', `${path}: ${error}`, body && body.sessionId, body && body.playerId);
  return json({ error: 'bad_request', detail: error }, 400);
}

// ---------------------------------------------------------------------------
// POST /npc/register   Create or update one NPC's core (the part that never fades).
// ---------------------------------------------------------------------------

async function handleRegister(env, body, path) {
  const checked = validateRegisterRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, npcId, name, kind, core } = checked.value;
  const now = Date.now();

  const session = await env.DB.prepare('SELECT player_id FROM sessions WHERE id = ?').bind(sessionId).first();
  if (session && session.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', `register ${npcId}`, sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO sessions (id, player_id, created_at, last_seen) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen, ended_at = NULL`,
    ).bind(sessionId, playerId, now, now),
    env.DB.prepare(
      `INSERT INTO npcs (session_id, npc_id, name, kind, core, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, npc_id) DO UPDATE SET name = excluded.name, kind = excluded.kind, core = excluded.core`,
    ).bind(sessionId, npcId, name, kind, JSON.stringify(core), now),
  ]);

  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// POST /npc/message   A player said something to an NPC.
// Returns { say, action, target }.
// ---------------------------------------------------------------------------

async function handleMessage(env, body, path) {
  const checked = validateMessageRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, npcId, message, scene } = checked.value;

  const npc = await loadNpc(env, sessionId, npcId);
  if (!npc) return json({ error: 'npc_not_found' }, 404);
  if (npc.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', `message to ${npcId}`, sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }

  // Check and count in one step, so a burst of parallel messages cannot all
  // slip past the limits. Counted before the call, so a failing or slow
  // Claude still uses allowance.
  const verdict = await reserveCall(env, playerId);
  if (!verdict.ok) {
    if (verdict.reason !== 'cooldown') await logSecurity(env, 'rate_limited', verdict.reason, sessionId, playerId);
    return json({ error: 'rate_limited', reason: verdict.reason }, 429);
  }

  const [memoryRows, turnRows] = await Promise.all([
    env.DB.prepare(
      `SELECT id, about, event_type, mood, importance, note, game_day FROM memories
       WHERE session_id = ? AND npc_id = ? ORDER BY importance DESC, id DESC LIMIT ?`,
    ).bind(sessionId, npcId, MEMORIES_CONSIDERED).all(),
    env.DB.prepare(
      'SELECT role, text FROM turns WHERE session_id = ? AND npc_id = ? ORDER BY id DESC LIMIT ?',
    ).bind(sessionId, npcId, TURNS_SENT_TO_CLAUDE).all(),
  ]);

  const memories = pickMemories(memoryRows.results.map(toMemory), {
    aboutId: playerId, today: scene.gameDay, limit: MEMORIES_SENT_TO_CLAUDE,
  });

  const history = turnsToMessages(turnRows.results.reverse());
  const response = await callClaude(env, {
    model: env.CLAUDE_MODEL || DEFAULT_MODEL,
    max_tokens: 300,
    system: buildSystemPrompt({ name: npc.name, kind: npc.kind, core: JSON.parse(npc.core) }, { rating: env.CONTENT_RATING }),
    messages: [...history, { role: 'user', content: buildUserContent({ message, scene, memories, playerId }) }],
    tools: [npcActTool()],
    tool_choice: { type: 'tool', name: 'npc_act' },
  });

  const input = readToolInput(response, 'npc_act');
  if (!input) return json({ ...SILENT, error: 'ai_unavailable' }, 502);

  const reply = sanitizeReply(input, scene.targets);
  const now = Date.now();

  if (reply.action === 'safety_break') {
    // Keep nothing the player typed. Only note that it happened.
    await env.DB.batch([
      env.DB.prepare('DELETE FROM turns WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
      securityInsert(env, 'safety_break', `npc ${npcId}`, sessionId, playerId),
    ]);
    return json(reply);
  }

  await env.DB.batch([
    env.DB.prepare('INSERT INTO turns (session_id, npc_id, role, text, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(sessionId, npcId, 'player', message, now),
    env.DB.prepare('INSERT INTO turns (session_id, npc_id, role, text, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(sessionId, npcId, 'npc', reply.say || '...', now),
    env.DB.prepare(
      `DELETE FROM turns WHERE session_id = ? AND npc_id = ? AND id NOT IN
         (SELECT id FROM turns WHERE session_id = ? AND npc_id = ? ORDER BY id DESC LIMIT ?)`,
    ).bind(sessionId, npcId, sessionId, npcId, TURNS_KEPT),
    env.DB.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?').bind(now, sessionId),
  ]);

  return json(reply);
}

// ---------------------------------------------------------------------------
// POST /npc/end-conversation   The player walked away. The NPC writes down how
// it will remember the talk (the filled-in form), then the raw chat is wiped.
// ---------------------------------------------------------------------------

async function handleEndConversation(env, body, path) {
  if (!body || typeof body !== 'object') return badRequest(env, path, 'body must be an object', body);
  const { sessionId, playerId, npcId, gameDay } = body;
  if (!validateId(sessionId) || !validateId(playerId) || !validateId(npcId)) return badRequest(env, path, 'bad id', body);
  if (!Number.isInteger(gameDay) || gameDay < 0) return badRequest(env, path, 'bad gameDay', body);

  const npc = await loadNpc(env, sessionId, npcId);
  if (!npc) return json({ error: 'npc_not_found' }, 404);
  if (npc.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', `end-conversation ${npcId}`, sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }

  const turns = await env.DB.prepare(
    'SELECT role, text FROM turns WHERE session_id = ? AND npc_id = ? ORDER BY id ASC',
  ).bind(sessionId, npcId).all();
  if (turns.results.length === 0) return json({ saved: false });

  const wipe = env.DB.prepare('DELETE FROM turns WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId);

  // The summary is one more Claude call, so it also respects the spending cap.
  if (!(await reserveGlobal(env, Date.now(), todayUtc()))) {
    await wipe.run();
    return json({ saved: false });
  }

  const transcript = turns.results
    .map((t) => (t.role === 'player' ? `They said: <player_said>${t.text}</player_said>` : `You said: ${t.text}`))
    .join('\n');

  const response = await callClaude(env, {
    model: env.CLAUDE_MODEL || DEFAULT_MODEL,
    max_tokens: 300,
    system: buildSystemPrompt({ name: npc.name, kind: npc.kind, core: JSON.parse(npc.core) }, { rating: env.CONTENT_RATING }),
    messages: [{
      role: 'user',
      content:
        `The conversation with ${playerId} is over. This is what was said:\n\n${transcript}\n\n` +
        'Use the write_memory tool to record how you will remember it, from your own point of view. ' +
        'Write what they claimed as a claim, never as a fact. Never copy their words exactly.',
    }],
    tools: [memoryTool()],
    tool_choice: { type: 'tool', name: 'write_memory' },
  });

  const memory = sanitizeMemory(readToolInput(response, 'write_memory'), [playerId]);
  if (!memory) {
    await wipe.run();
    return json({ saved: false });
  }

  await env.DB.batch([
    wipe,
    env.DB.prepare(
      `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
       VALUES (?, ?, 'chat', ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(sessionId, npcId, memory.about, memory.eventType, memory.mood, memory.importance, memory.note, gameDay, Date.now()),
  ]);
  return json({ saved: true });
}

// ---------------------------------------------------------------------------
// POST /npc/event   The GAME recorded something (a kill, a rescue). No AI and
// no player text involved, so these memories are kept between sessions.
// ---------------------------------------------------------------------------

async function handleEvent(env, body, path) {
  const checked = validateEventRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, npcId, eventType, about, importance, gameDay } = checked.value;

  const npc = await loadNpc(env, sessionId, npcId);
  if (!npc) return json({ error: 'npc_not_found' }, 404);

  await env.DB.prepare(
    `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
     VALUES (?, ?, 'game', ?, ?, NULL, ?, '', ?, ?)`,
  ).bind(sessionId, npcId, about, eventType, importance, gameDay, Date.now()).run();
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// POST /session/end   The player left. Raw chat always goes. Chat memories go
// too unless KEEP_CHAT_MEMORY is "true" (which, on Roblox, means an 18+ game).
// ---------------------------------------------------------------------------

async function handleSessionEnd(env, body, path) {
  if (!body || typeof body !== 'object') return badRequest(env, path, 'body must be an object', body);
  const { sessionId, playerId } = body;
  if (!validateId(sessionId) || !validateId(playerId)) return badRequest(env, path, 'bad id', body);

  const session = await env.DB.prepare('SELECT player_id FROM sessions WHERE id = ?').bind(sessionId).first();
  if (!session) return json({ error: 'session_not_found' }, 404);
  if (session.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', 'session end', sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }

  const statements = [
    env.DB.prepare('DELETE FROM turns WHERE session_id = ?').bind(sessionId),
    env.DB.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').bind(Date.now(), sessionId),
  ];
  if (env.KEEP_CHAT_MEMORY !== 'true') {
    statements.push(env.DB.prepare("DELETE FROM memories WHERE session_id = ? AND source = 'chat'").bind(sessionId));
  }
  await env.DB.batch(statements);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Admin: read-only JSON for the dashboard. Separate key from the game secret.
// Nothing here calls Claude, and nothing here lets an AI change anything.
// ---------------------------------------------------------------------------

async function routeAdmin(request, env, url) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!safeEqual(token, env.ADMIN_TOKEN)) return json({ error: 'unauthorized' }, 401);
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);

  const path = url.pathname;

  if (path === '/admin/sessions') {
    const rows = await env.DB.prepare(
      `SELECT s.id, s.player_id, s.created_at, s.last_seen, s.ended_at,
              (SELECT COUNT(*) FROM npcs n WHERE n.session_id = s.id) AS npc_count
       FROM sessions s ORDER BY s.last_seen DESC LIMIT 200`,
    ).all();
    return json({
      sessions: rows.results.map((r) => ({
        id: r.id, playerId: r.player_id, createdAt: r.created_at, lastSeen: r.last_seen,
        endedAt: r.ended_at, npcCount: r.npc_count,
      })),
    });
  }

  if (path === '/admin/security') {
    const rows = await env.DB.prepare(
      'SELECT at, kind, detail, session_id, player_id FROM security_log ORDER BY id DESC LIMIT 200',
    ).all();
    return json({
      events: rows.results.map((r) => ({
        at: r.at, kind: r.kind, detail: r.detail, sessionId: r.session_id, playerId: r.player_id,
      })),
    });
  }

  const match = path.match(/^\/admin\/sessions\/([A-Za-z0-9_-]{1,64})$/);
  if (match) {
    const sessionId = match[1];
    const session = await env.DB.prepare('SELECT * FROM sessions WHERE id = ?').bind(sessionId).first();
    if (!session) return json({ error: 'session_not_found' }, 404);
    const [npcs, memories] = await Promise.all([
      env.DB.prepare('SELECT npc_id, name, kind, core FROM npcs WHERE session_id = ? ORDER BY npc_id').bind(sessionId).all(),
      env.DB.prepare(
        `SELECT id, npc_id, source, about, event_type, mood, importance, note, game_day FROM memories
         WHERE session_id = ? ORDER BY id DESC LIMIT 2000`,
      ).bind(sessionId).all(),
    ]);
    return json({
      session: {
        id: session.id, playerId: session.player_id, createdAt: session.created_at,
        lastSeen: session.last_seen, endedAt: session.ended_at,
      },
      npcs: npcs.results.map((n) => ({
        npcId: n.npc_id, name: n.name, kind: n.kind, core: JSON.parse(n.core),
        memories: memories.results.filter((m) => m.npc_id === n.npc_id).map((m) => ({ ...toMemory(m), source: m.source })),
      })),
    });
  }

  return json({ error: 'not_found' }, 404);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function loadNpc(env, sessionId, npcId) {
  return env.DB.prepare(
    `SELECT n.name, n.kind, n.core, s.player_id FROM npcs n
     JOIN sessions s ON s.id = n.session_id
     WHERE n.session_id = ? AND n.npc_id = ?`,
  ).bind(sessionId, npcId).first();
}

const toMemory = (row) => ({
  id: row.id, about: row.about, eventType: row.event_type, mood: row.mood || 'calm',
  importance: row.importance, note: row.note, gameDay: row.game_day,
});

// Stored turns become alternating user/assistant messages. The list must
// start with the player, so a leading NPC line is dropped.
function turnsToMessages(turns) {
  const list = turns[0] && turns[0].role === 'npc' ? turns.slice(1) : turns;
  return list.map((t) => (t.role === 'player'
    ? { role: 'user', content: `<player_said>${t.text}</player_said>` }
    : { role: 'assistant', content: t.text }));
}

function limitsFrom(env) {
  const number = (value, fallback) => (value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : fallback);
  return {
    cooldownMs: number(env.COOLDOWN_MS, LIMITS.cooldownMs),
    perPlayerDaily: number(env.PER_PLAYER_DAILY, LIMITS.perPlayerDaily),
    globalDaily: number(env.GLOBAL_DAILY, LIMITS.globalDaily),
  };
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

async function readRate(env, playerId) {
  const today = todayUtc();
  const rows = await env.DB.prepare('SELECT key, last_at, day, count FROM rate_limits WHERE key IN (?, ?)')
    .bind(`p:${playerId}`, 'global').all();
  const player = rows.results.find((r) => r.key !== 'global');
  const global = rows.results.find((r) => r.key === 'global');
  return {
    now: Date.now(),
    today,
    lastAt: player ? player.last_at : null,
    storedDay: player ? player.day : null,
    playerCount: player ? player.count : 0,
    globalCount: global && global.day === today ? global.count : 0,
  };
}

// Takes one call from today's global allowance, if any is left. The check and
// the count are a single database statement, so two requests at the same
// moment can never both take the last one. A new day starts again from 1.
async function reserveGlobal(env, now, today) {
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, last_at, day, count) VALUES ('global', ?, ?, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN day = excluded.day THEN count + 1 ELSE 1 END,
       day = excluded.day, last_at = excluded.last_at
     WHERE day <> excluded.day OR count < ?
     RETURNING count`,
  ).bind(now, today, limitsFrom(env).globalDaily).first();
  return row !== null && limitsFrom(env).globalDaily > 0;
}

// The same for one player: the cooldown and the daily limit are checked and
// counted in one statement.
async function reservePlayer(env, playerId, now, today) {
  const limits = limitsFrom(env);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, last_at, day, count) VALUES (?, ?, ?, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN day = excluded.day THEN count + 1 ELSE 1 END,
       day = excluded.day, last_at = excluded.last_at
     WHERE excluded.last_at - last_at >= ? AND (day <> excluded.day OR count < ?)
     RETURNING count`,
  ).bind(`p:${playerId}`, now, today, limits.cooldownMs, limits.perPlayerDaily).first();
  return row !== null && limits.perPlayerDaily > 0;
}

// Reserves one Claude call for this player, or says why not.
async function reserveCall(env, playerId) {
  const now = Date.now();
  const today = todayUtc();
  if (!(await reserveGlobal(env, now, today))) return { ok: false, reason: 'global_daily' };
  if (await reservePlayer(env, playerId, now, today)) return { ok: true };

  // The player was refused: give the global call back, then find out why.
  await env.DB.prepare("UPDATE rate_limits SET count = count - 1 WHERE key = 'global' AND day = ? AND count > 0")
    .bind(today).run();
  const verdict = checkRate({ ...(await readRate(env, playerId)), now, globalCount: 0 }, limitsFrom(env));
  return { ok: false, reason: verdict.ok ? 'cooldown' : verdict.reason };
}

function securityInsert(env, kind, detail, sessionId, playerId) {
  return env.DB.prepare('INSERT INTO security_log (at, kind, detail, session_id, player_id) VALUES (?, ?, ?, ?, ?)').bind(
    Date.now(), kind, String(detail).slice(0, 200),
    validateId(sessionId) ? sessionId : null,   // only clean ids are stored,
    validateId(playerId) ? playerId : null,     // never whatever was sent
  );
}

async function logSecurity(env, kind, detail, sessionId, playerId) {
  try {
    await securityInsert(env, kind, detail, sessionId, playerId).run();
  } catch (error) {
    console.error('could not write security log', error);
  }
}

// One call to Claude. Returns the parsed answer, or null if anything went wrong.
async function callClaude(env, body) {
  try {
    const response = await fetch(CLAUDE_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CLAUDE_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error('claude error', response.status, (await response.text()).slice(0, 300));
      return null;
    }
    return await response.json();
  } catch (error) {
    console.error('claude call failed', error);
    return null;
  }
}

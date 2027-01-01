// What every route needs: answering in JSON, the security log, the rate limits,
// loading an NPC, and the one function that calls Claude.
//
// All SQL uses "?" placeholders (bind), never text glued together, so player
// text can never become part of a database command.

import {
  LIMITS, checkRate, validateId, buildSystem, npcActTool, memoryTool, readToolInput,
} from './lib.js';
import { MIND_LIMITS, npcThinkTool, costMicroUsd } from './minds.js';
import { npcReplyTool } from './errands.js';
import { nightTool } from './nights.js';
import { pageTool } from './book.js';
import { tellingTool } from './telling.js';
import { loreOf, toSky, deep, toolsForSky, fromSky } from './lore.js';

const CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = 'claude-haiku-5-5';
const CLAUDE_TIMEOUT_MS = 15000;
// A model that thinks before it writes (any but the default kind) is given longer, and room to think in.
const SLOW_TIMEOUT_MS = 45000;
const ROOM_TO_THINK = 6000;
// What a million tokens cost on the models a call may name, where it is not the default one (whose prices are PRICES in minds.js).
const OTHER_PRICES = { 'claude-opus-5-6': { input: 4, cacheWrite: 5, cacheRead: 0.20, output: 20 } };
// The default kind of model can be made to answer with one tool. The larger ones cannot: they are offered that tool alone and told to use it.
const canBeMade = (model) => model.includes('haiku');
// The most Claude may write in one answer. A spoken line is some forty tokens,
// but with strict tools output that is never returned counts toward the limit
// too, and an answer that hits it is thrown away whole. Only what is really
// written costs money, so the limit is set where no honest answer reaches it.
const ROOM_FOR_ANSWER = 1000;

// Every call sends the same five tools and forces the one it wants. Claude
// keeps the tools and the world book together in its short-lived copy, so a
// different list for each kind of call would mean paying full price three times.
const TOOLS = [npcActTool(), memoryTool(), npcThinkTool(), nightTool(), pageTool(), tellingTool(), npcReplyTool()];
let skyTools = null; // (the same tools in a sky world's words, made the first time one is asked for: lore.js)

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

export const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });

export async function badRequest(env, path, error, body) {
  await logSecurity(env, 'bad_request', `${path}: ${error}`, body && body.sessionId, body && body.playerId);
  return json({ error: 'bad_request', detail: error }, 400);
}

export function loadNpc(env, sessionId, npcId) {
  return env.DB.prepare(
    `SELECT n.name, n.kind, n.core, s.player_id, s.ended_at FROM npcs n
     JOIN sessions s ON s.id = n.session_id
     WHERE n.session_id = ? AND n.npc_id = ?`,
  ).bind(sessionId, npcId).first();
}

export const toMemory = (row) => ({
  id: row.id, about: row.about, eventType: row.event_type, mood: row.mood || 'calm',
  importance: row.importance, note: row.note, gameDay: row.game_day,
});

export function limitsFrom(env) {
  const number = (value, fallback) => (value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : fallback);
  return {
    cooldownMs: number(env.COOLDOWN_MS, LIMITS.cooldownMs),
    perPlayerDaily: number(env.PER_PLAYER_DAILY, LIMITS.perPlayerDaily),
    globalDaily: number(env.GLOBAL_DAILY, LIMITS.globalDaily),
    monthlyBudgetUsd: number(env.MONTHLY_BUDGET_USD, 200),
    thinkPerPlayerDaily: number(env.THINK_PER_PLAYER_DAILY, MIND_LIMITS.perPlayerDaily),
    thinkGlobalDaily: number(env.THINK_GLOBAL_DAILY, MIND_LIMITS.globalDaily),
    thinkCooldownMs: number(env.THINK_COOLDOWN_MS, MIND_LIMITS.npcCooldownMs),
  };
}

export const todayUtc = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Kept reckonings (table `kept`). Some answers cost a walk through many rows and change slowly: what the whole village
// makes of somebody, what the month has cost. They are reckoned at most once in KEPT_SECONDS and kept, so that a
// thought reads one row for each instead of adding everything up again. KEPT_SECONDS "0" reckons every time.
// ---------------------------------------------------------------------------

export const KEPT_SECONDS = 60;
const keptMs = (env) => {
  const seconds = Number(env.KEPT_SECONDS);
  return (env.KEPT_SECONDS !== undefined && env.KEPT_SECONDS !== '' && Number.isFinite(seconds) ? seconds : KEPT_SECONDS) * 1000;
};
export const keptStatement = (env, sessionId, what) =>
  env.DB.prepare('SELECT value, at FROM kept WHERE session_id = ? AND what = ?').bind(sessionId, what);
// The kept value if it is still fresh, else null. row: { value, at } or nothing.
export function freshKept(env, row) {
  if (!row || Date.now() - row.at >= keptMs(env)) return null;
  try { return JSON.parse(row.value); } catch { return null; }
}
export const keepStatement = (env, sessionId, what, value) => env.DB.prepare(
  `INSERT INTO kept (session_id, what, value, at) VALUES (?, ?, ?, ?)
   ON CONFLICT(session_id, what) DO UPDATE SET value = excluded.value, at = excluded.at`,
).bind(sessionId, what, JSON.stringify(value), Date.now());

// What a request costs the database: rows read and rows written, as D1 counts them (it is these two the plan's limits
// and prices are on). Every question goes through here and is added to the tally of its request.
export function meteredDb(db, tally) {
  const count = (result) => {
    const meta = (result && result.meta) || {};
    tally.read += meta.rows_read || 0;
    tally.written += meta.rows_written || 0;
    tally.queries += 1;
    return result;
  };
  const wrap = (statement) => ({
    statement,
    bind: (...args) => wrap(statement.bind(...args)),
    all: async () => count(await statement.all()),
    run: async () => count(await statement.run()),
    first: async (column) => {
      const row = count(await statement.all()).results[0];
      if (row === undefined) return null;
      return column === undefined ? row : row[column];
    },
  });
  return {
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: async (statements) => (await db.batch(statements.map((s) => s.statement))).map(count),
  };
}

// The tallies are added up by day and kind of request in the table db_use, for the owner's page. Writing a row costs
// far more than reading one, so only one request in DB_USE_SAMPLE (10) is written down, counted for that many: the
// sums are estimates that even out over a day. DB_USE_SAMPLE "0" writes nothing down, "1" every request.
export const DB_USE_SAMPLE = 10;
export function dbUseSample(env) {
  const every = Number(env.DB_USE_SAMPLE);
  return env.DB_USE_SAMPLE !== undefined && env.DB_USE_SAMPLE !== '' && Number.isFinite(every) && every >= 0 ? Math.floor(every) : DB_USE_SAMPLE;
}
export const dbUseKind = (path) => ({ '/npc/think': 'think', '/npc/message': 'talk', '/god/prayers': 'prayers' }[path] || 'other');
export function dbUseStatement(db, kind, tally, weight) {
  return db.prepare(
    `INSERT INTO db_use (day, kind, requests, rows_read, rows_written) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(day, kind) DO UPDATE SET requests = requests + excluded.requests,
       rows_read = rows_read + excluded.rows_read, rows_written = rows_written + excluded.rows_written`,
  ).bind(todayUtc(), kind, weight, tally.read * weight, tally.written * weight + 1);
}

export async function readRate(env, playerId) {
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
export async function reserveGlobal(env, now, today) {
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
export async function reservePlayer(env, playerId, now, today) {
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
export async function reserveCall(env, playerId) {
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

// Puts a row in only while the player is still here. Claude can take seconds to
// answer; if the player has left meanwhile, everything of theirs is already
// wiped, and nothing may be written back. Bind the session id last.
export const usualModel = (env) => env.CLAUDE_MODEL || DEFAULT_MODEL;
export const WHILE_HERE = 'WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ? AND ended_at IS NULL)';

export function securityInsert(env, kind, detail, sessionId, playerId) {
  return env.DB.prepare('INSERT INTO security_log (at, kind, detail, session_id, player_id) VALUES (?, ?, ?, ?, ?)').bind(
    Date.now(), kind, String(detail).slice(0, 200),
    validateId(sessionId) ? sessionId : null,   // only clean ids are stored,
    validateId(playerId) ? playerId : null,     // never whatever was sent
  );
}

export async function logSecurity(env, kind, detail, sessionId, playerId) {
  try {
    await securityInsert(env, kind, detail, sessionId, playerId).run();
  } catch (error) {
    console.error('could not write security log', error);
  }
}

// Takes one use of an allowance, if any is left: "at most `daily` a day, and at
// least `cooldownMs` between two". Checked and counted in one statement, so two
// requests at the same moment can never both take the last one. Returns how many
// are used today, or 0 if there was none left to take.
//
// Two requests in the same blink can reach the database in the other order than
// their clocks say. Without a cooldown the time is therefore not asked about at
// all, or the later one would be refused as if the day were used up. The latest
// moment is the one that is kept.
export async function takeAllowance(env, key, { daily, cooldownMs = 0 }) {
  if (!(daily > 0)) return 0;
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, last_at, day, count) VALUES (?, ?, ?, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN day = excluded.day THEN count + 1 ELSE 1 END,
       day = excluded.day, last_at = MAX(last_at, excluded.last_at)
     WHERE (? <= 0 OR excluded.last_at - last_at >= ?) AND (day <> excluded.day OR count < ?)
     RETURNING count`,
  ).bind(key, Date.now(), todayUtc(), cooldownMs, cooldownMs, daily).first();
  return row === null ? 0 : row.count;
}

// Asks Claude to answer as one character with one of the tools. Returns what it
// filled in, or null if anything went wrong. "purpose" is talk, memory or think,
// and only decides where the cost is written down.
// room: tokens for the answer, where it must be longer than a spoken line or a thought (the telling).
//
// only: a tool that is not among the shared ones, sent alone (its form is then never part of any other call).
// model: another model than the one the rest of the game uses, for this call. spent: an object that is given what the call cost.
// world: the id of the world the character lives in. It decides the lore (lore.js), so no call is made without it:
// a call that did not say would be given the ordinary book, in a sky world too.
export async function askCharacter(env, { npc, world, messages, tool, purpose, room = ROOM_FOR_ANSWER, only = null, model = null, spent = null }) {
  if (typeof world !== 'string' || world === '') {
    console.error('askCharacter without a world', purpose);
    return null;
  }
  const sky = loreOf(world) === 'sky';
  if (sky) skyTools ||= toolsForSky(TOOLS);
  const usual = env.CLAUDE_MODEL || DEFAULT_MODEL;
  const slow = model !== null && model !== usual && !canBeMade(model);
  const response = await callClaude(env, {
    model: model || usual,
    max_tokens: slow ? room + ROOM_TO_THINK : room,
    system: buildSystem({ name: npc.name, kind: npc.kind, core: JSON.parse(npc.core) }, { rating: env.CONTENT_RATING, lore: sky ? 'sky' : '' }),
    messages: sky ? deep(messages, toSky) : messages,
    tools: sky ? (only ? toolsForSky([only]) : skyTools) : (only ? [only] : TOOLS),
    tool_choice: slow ? { type: 'auto' } : { type: 'tool', name: tool },
  }, slow ? SLOW_TIMEOUT_MS : CLAUDE_TIMEOUT_MS);
  if (!response) return null;
  const cost = costMicroUsd(response.usage, (model && OTHER_PRICES[model]) || undefined);
  if (spent) spent.microUsd = (spent.microUsd || 0) + cost;
  await recordSpend(env, purpose, cost);
  // An answer that was cut off or refused can still look like a whole one.
  if (response.stop_reason !== 'tool_use') {
    // How much was written and as what, never the words themselves.
    const written = (Array.isArray(response.content) ? response.content : []).map((b) => (b && b.type) || '?').join('+') || 'nothing';
    console.error('claude stopped early', purpose, response.stop_reason, `output_tokens=${response.usage && response.usage.output_tokens}`, `blocks=${written}`);
    return null;
  }
  const input = readToolInput(response, tool);
  return sky ? fromSky(input) : input;
}

// True once the whole month's money is spent. Thinking stops earlier than this
// (see budgetPace in minds.js), so talking is the last thing to go.
export async function monthIsSpent(env) {
  const { spentMicro, budgetUsd } = await spendThisMonth(env);
  return spentMicro >= budgetUsd * 1e6;
}

// What this calendar month has cost so far, against the budget.
// Summed from the cost diary at most once in KEPT_SECONDS: a thought that asks in between reads the kept sum.
export async function spendThisMonth(env) {
  const month = todayUtc().slice(0, 7);
  const what = `spend:${month}`;
  const kept = freshKept(env, await keptStatement(env, '', what).first());
  if (kept !== null) return { spentMicro: Number(kept) || 0, budgetUsd: limitsFrom(env).monthlyBudgetUsd };
  const row = await env.DB.prepare(
    `INSERT INTO kept (session_id, what, value, at) SELECT '', ?, COALESCE(SUM(micro_usd), 0), ? FROM spend WHERE day >= ?
     ON CONFLICT(session_id, what) DO UPDATE SET value = excluded.value, at = excluded.at RETURNING value`,
  ).bind(what, Date.now(), `${month}-01`).first();
  return { spentMicro: Number(row && row.value) || 0, budgetUsd: limitsFrom(env).monthlyBudgetUsd };
}

// The diary of what Claude has really cost, in millionths of a dollar.
async function recordSpend(env, purpose, microUsd) {
  try {
    await env.DB.prepare(
      `INSERT INTO spend (day, purpose, calls, micro_usd) VALUES (?, ?, 1, ?)
       ON CONFLICT(day, purpose) DO UPDATE SET calls = calls + 1, micro_usd = micro_usd + excluded.micro_usd`,
    ).bind(todayUtc(), purpose, microUsd).run();
  } catch (error) {
    // A missing line in the diary must never cost the player an answer.
    console.error('could not write spend', error);
  }
}

// One call to Claude. Returns the parsed answer, or null if anything went wrong.
async function callClaude(env, body, timeoutMs = CLAUDE_TIMEOUT_MS) {
  try {
    const response = await fetch(CLAUDE_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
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

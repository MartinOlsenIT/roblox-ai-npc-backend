// The villagers' own lives: thinking, passing on gossip, praying, and gods who
// answer. The rules are in minds.js; this file reads and writes the database.
//
//   /npc/think     one villager thinks and gets the next few things to do
//   /npc/told      the game says that a piece of gossip was really spoken
//   /god/prayers   prayers that wait for an answer
//   /god/answer    a god answered one
//
// The game decides who may act as a god. These routes trust the game secret.

import { pickMemories } from './lib.js';
import {
  json, badRequest, logSecurity, loadNpc, toMemory, limitsFrom,
  takeAllowance, askCharacter, spendThisMonth,
} from './common.js';
import {
  ANSWERS, MIND_LIMITS,
  validateThinkRequest, validateToldRequest, validateAnswerRequest,
  buildThinkContent, sanitizeThought, mayPray, gossipWeight,
  answerNote, silenceNote, clampFaith, budgetPace, nextThinkIn, cutAtWord,
} from './minds.js';
import { GODS } from './world.js';

const MEMORIES_IN_A_THOUGHT = 5;
const PRAYERS_IN_A_THOUGHT = 2;

// Adds or takes trust. A villager without a row starts like most people.
function changeFaith(env, sessionId, npcId, god, by, floor = 0) {
  const start = clampFaith(MIND_LIMITS.faithStart + by);
  return env.DB.prepare(
    `INSERT INTO faith (session_id, npc_id, god, level) VALUES (?, ?, ?, ?)
     ON CONFLICT(session_id, npc_id, god) DO UPDATE SET level = MAX(MIN(level, ?), MIN(?, level + ?))`,
  ).bind(sessionId, npcId, god, start, floor, MIND_LIMITS.faithMax, by);
}

function remember(env, sessionId, npcId, { source, about, eventType, mood, importance, note, gameDay }) {
  return env.DB.prepare(
    `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(sessionId, npcId, source, about, eventType, mood, importance, note, gameDay, Date.now());
}

const slower = (reason, seconds) => json({ error: 'rate_limited', reason, nextThinkIn: seconds }, 429);

// ---------------------------------------------------------------------------
// POST /npc/think
// ---------------------------------------------------------------------------

export async function handleThink(env, body, path) {
  const checked = validateThinkRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, npcId, scene } = checked.value;

  const npc = await loadNpc(env, sessionId, npcId);
  if (!npc) return json({ error: 'npc_not_found' }, 404);
  if (npc.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', `think ${npcId}`, sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }

  // Money first. Two thoughts at the same moment may both see the last cent;
  // that is a few hundredths of a cent too much, and not worth a lock.
  const now = new Date();
  const month = await spendThisMonth(env);
  const budget = budgetPace({
    ...month,
    dayOfMonth: now.getUTCDate(),
    daysInMonth: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate(),
  });
  if (!budget.ok) return slower('month_budget', 3600);

  // Then the allowances: this villager, this player, everybody.
  const limits = limitsFrom(env);
  if (!(await takeAllowance(env, `t:${sessionId}:${npcId}`, { daily: limits.thinkPerPlayerDaily, cooldownMs: limits.thinkCooldownMs }))) {
    return slower('cooldown', nextThinkIn(scene.near, budget.pace));
  }
  if (!(await takeAllowance(env, `tp:${playerId}`, { daily: limits.thinkPerPlayerDaily }))) return slower('player_daily', 3600);
  if (!(await takeAllowance(env, 'think_global', { daily: limits.thinkGlobalDaily }))) return slower('global_daily', 3600);

  const [memoryRows, mind, faithRows, prayerRows, npcRows] = (await env.DB.batch([
    env.DB.prepare(
      `SELECT id, about, event_type, mood, importance, note, game_day FROM memories
       WHERE session_id = ? AND npc_id = ? ORDER BY importance DESC, id DESC LIMIT 200`,
    ).bind(sessionId, npcId),
    env.DB.prepare('SELECT mood, thought FROM minds WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare('SELECT god, level FROM faith WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare(
      'SELECT id, god, kind, game_day, answer FROM prayers WHERE session_id = ? AND npc_id = ? ORDER BY id DESC LIMIT 10',
    ).bind(sessionId, npcId),
    env.DB.prepare('SELECT npc_id, name, core FROM npcs WHERE session_id = ?').bind(sessionId),
  ])).map((r) => r.results);

  // A god gets at least one whole day and night to answer. After that the
  // prayer becomes a memory of silence.
  const waited = (p) => scene.gameDay - p.game_day >= 2;
  const silent = prayerRows.filter((p) => p.answer === null && waited(p));
  if (silent.length > 0) {
    await env.DB.batch(silent.flatMap((p) => [
      env.DB.prepare("UPDATE prayers SET answer = 'silence' WHERE id = ? AND answer IS NULL").bind(p.id),
      changeFaith(env, sessionId, npcId, p.god, -1, MIND_LIMITS.silenceFloor),
      remember(env, sessionId, npcId, {
        source: 'game', about: p.god, eventType: 'prayer_unanswered', mood: 'sad', importance: 4,
        note: silenceNote(p), gameDay: scene.gameDay,
      }),
    ]));
  }

  const allMemories = memoryRows.map(toMemory);
  const people = npcRows.filter((r) => scene.people.includes(r.npc_id)).map((r) => {
    const core = JSON.parse(r.core);
    return { id: r.npc_id, name: r.name, job: core.job, temper: core.personality };
  });
  const canPray = mayPray({
    lastPrayerDay: prayerRows.length ? prayerRows[0].game_day : null, gameDay: scene.gameDay, sights: scene.sights,
  });

  const input = await askCharacter(env, {
    npc,
    messages: [{
      role: 'user',
      content: buildThinkContent({
        scene,
        playerId,
        people,
        memories: pickMemories(allMemories, { aboutId: playerId, today: scene.gameDay, limit: MEMORIES_IN_A_THOUGHT }),
        mind: mind[0] || null,
        faith: Object.fromEntries(faithRows.map((r) => [r.god, r.level])),
        prayers: prayerRows
          .filter((p) => p.answer === null && !waited(p))
          .slice(0, PRAYERS_IN_A_THOUGHT)
          .map((p) => ({ god: p.god, kind: p.kind, gameDay: p.game_day })),
        canPray,
      }),
    }],
    tool: 'npc_think',
    maxTokens: 500,
    purpose: 'think',
  });

  const thought = sanitizeThought(input, { scene, playerId, listeners: people.map((p) => p.id), canPray });
  if (!thought) return json({ error: 'ai_unavailable', nextThinkIn: nextThinkIn(false, budget.pace) }, 502);

  const stamp = Date.now();
  const writes = [
    env.DB.prepare(
      `INSERT INTO minds (session_id, npc_id, mood, thought, game_day, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, npc_id) DO UPDATE SET
         mood = excluded.mood, thought = excluded.thought, game_day = excluded.game_day, updated_at = excluded.updated_at`,
    ).bind(sessionId, npcId, thought.mood, thought.thought, scene.gameDay, stamp),
    // A new plan replaces the old one, so gossip that was never spoken is gone.
    env.DB.prepare('DELETE FROM tellings WHERE session_id = ? AND speaker = ?').bind(sessionId, npcId),
    env.DB.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?').bind(stamp, sessionId),
  ];

  const spoken = thought.steps.filter((s) => s.do === 'talk_to' && s.with !== playerId);
  for (const step of spoken) {
    writes.push(env.DB.prepare(
      `INSERT INTO tellings (session_id, speaker, listener, about, note, importance, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    ).bind(
      sessionId, npcId, step.with, step.about || npcId,
      cutAtWord(`${npc.name} told me: ${step.say}`, 180), gossipWeight(step.about, allMemories), stamp,
    ));
  }
  if (thought.prayer) {
    const { god, kind, words } = thought.prayer;
    writes.push(env.DB.prepare(
      `INSERT INTO prayers (session_id, npc_id, god, kind, words, game_day, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    ).bind(sessionId, npcId, god, kind, words, scene.gameDay, stamp));
  }

  const ids = (await env.DB.batch(writes)).slice(3).map((r) => r.results[0].id);
  spoken.forEach((step, i) => { step.tellId = ids[i]; });

  return json({
    mood: thought.mood,
    thought: thought.thought,
    steps: thought.steps,
    prayer: thought.prayer ? { id: ids.at(-1), ...thought.prayer } : null,
    nextThinkIn: nextThinkIn(scene.near, budget.pace),
  });
}

// ---------------------------------------------------------------------------
// POST /npc/told   The words were spoken next to the listener. Now they know.
// ---------------------------------------------------------------------------

export async function handleTold(env, body, path) {
  const checked = validateToldRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, tellId, gameDay } = checked.value;
  if (!(await ownsSession(env, sessionId, playerId, 'told'))) return json({ error: 'forbidden' }, 403);

  // Taking the row away and reading it is one statement: it is told only once.
  const telling = await env.DB.prepare(
    'DELETE FROM tellings WHERE id = ? AND session_id = ? RETURNING speaker, listener, about, note, importance',
  ).bind(tellId, sessionId).first();
  if (!telling) return json({ heard: false });

  await env.DB.batch([
    // The same person telling the same thing again does not make a second memory.
    env.DB.prepare(
      `DELETE FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'gossip' AND about = ? AND game_day = ?
         AND importance <= ?`,
    ).bind(sessionId, telling.listener, telling.about, gameDay, telling.importance),
    remember(env, sessionId, telling.listener, {
      source: 'gossip', about: telling.about, eventType: 'heard_from', mood: 'curious',
      importance: telling.importance, note: telling.note, gameDay,
    }),
    env.DB.prepare(
      `DELETE FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'gossip' AND id NOT IN
         (SELECT id FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'gossip' ORDER BY id DESC LIMIT ?)`,
    ).bind(sessionId, telling.listener, sessionId, telling.listener, MIND_LIMITS.gossipKept),
  ]);
  return json({ heard: true });
}

// ---------------------------------------------------------------------------
// POST /god/prayers   Prayers that still wait, newest first.
// ---------------------------------------------------------------------------

export async function handlePrayers(env, body, path) {
  const { sessionId, playerId } = body || {};
  const checked = validateToldRequest({ sessionId, playerId, tellId: 1, gameDay: 0 });
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  if (!(await ownsSession(env, sessionId, playerId, 'prayers'))) return json({ error: 'forbidden' }, 403);

  const rows = await env.DB.prepare(
    `SELECT p.id, p.npc_id, n.name, p.god, p.kind, p.words, p.game_day FROM prayers p
     JOIN npcs n ON n.session_id = p.session_id AND n.npc_id = p.npc_id
     WHERE p.session_id = ? AND p.answer IS NULL ORDER BY p.id DESC LIMIT 20`,
  ).bind(sessionId).all();
  return json({
    prayers: rows.results.map((r) => ({
      id: r.id, npcId: r.npc_id, name: r.name, god: r.god, kind: r.kind, words: r.words, gameDay: r.game_day,
    })),
  });
}

// ---------------------------------------------------------------------------
// POST /god/answer   The villager remembers it, and trusts that god more or less.
// ---------------------------------------------------------------------------

export async function handleAnswer(env, body, path) {
  const checked = validateAnswerRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, prayerId, answer, gameDay } = checked.value;
  if (!(await ownsSession(env, sessionId, playerId, 'answer'))) return json({ error: 'forbidden' }, 403);

  const prayer = await env.DB.prepare(
    `UPDATE prayers SET answer = ? WHERE id = ? AND session_id = ? AND answer IS NULL
     RETURNING npc_id, god, kind`,
  ).bind(answer, prayerId, sessionId).first();
  if (!prayer || !Object.hasOwn(GODS, prayer.god)) return json({ answered: false });

  const how = ANSWERS[answer];
  await env.DB.batch([
    changeFaith(env, sessionId, prayer.npc_id, prayer.god, how.faith),
    remember(env, sessionId, prayer.npc_id, {
      source: 'game', about: prayer.god, eventType: how.event, mood: how.mood, importance: 8,
      note: answerNote(answer, prayer), gameDay,
    }),
  ]);
  return json({ answered: true, npcId: prayer.npc_id });
}

async function ownsSession(env, sessionId, playerId, what) {
  const session = await env.DB.prepare('SELECT player_id FROM sessions WHERE id = ?').bind(sessionId).first();
  if (session && session.player_id === playerId) return true;
  await logSecurity(env, 'wrong_session', what, sessionId, playerId);
  return false;
}

// The world's own memory: what has happened, and how far the story has come.
// The rules are in news.js; this file reads and writes the database.
//
//   /world/event     the game says that something happened that people talk about
//   /world/story     the player passed a checkpoint of the story
//   /world/history   everything so far, for the game's history tab and story bar
//   /npc/gone        a villager is dead and buried
//
// None of these call Claude. The news reaches the villagers through
// /npc/think and /npc/message, which read it with worldStatements below.

import { json, badRequest, logSecurity, takeAllowance } from './common.js';
import { madeOf } from './lib.js';
import { NEWS_LIMITS, validateNewsRequest, validateStoryRequest, validateHistoryRequest, validateGoneRequest } from './news.js';

// The two questions a thought or a talk asks about the world.
export function worldStatements(env, sessionId) {
  return [
    env.DB.prepare(
      'SELECT id, text, place, weight, far, game_day FROM happenings WHERE session_id = ? ORDER BY id DESC LIMIT ?',
    ).bind(sessionId, NEWS_LIMITS.considered),
    env.DB.prepare('SELECT knows, game_day FROM story WHERE session_id = ? ORDER BY id').bind(sessionId),
  ];
}

// The named places of this world (told by the game with each thought).
export const placesStatement = (env, sessionId) => env.DB.prepare('SELECT list FROM places WHERE session_id = ?').bind(sessionId);
export function readPlaces(rows) {
  try {
    const list = rows.length ? JSON.parse(rows[0].list) : [];
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
// Who is dead and buried in this world.
export const goneStatement = (env, sessionId) => env.DB.prepare('SELECT npc_id FROM gone WHERE session_id = ?').bind(sessionId);

// Everybody but the one who is asked, with what they do. The buried are kept,
// marked, and last: people still speak of them.
export function otherPeople(npcRows, npcId, goneRows = []) {
  const buried = new Set(goneRows.map((r) => r.npc_id));
  return npcRows.filter((r) => r.npc_id !== npcId).map((r) => {
    let core = {};
    try { core = JSON.parse(r.core) || {}; } catch { /* a core that cannot be read says nothing */ }
    const gone = buried.has(r.npc_id);
    return {
      name: r.name, gone, made: madeOf(core), job: typeof core.job === 'string' ? core.job : '',
      worksAt: !gone && typeof core.works_at === 'string' ? core.works_at : '',
    };
  }).sort((a, b) => Number(a.gone) - Number(b.gone));
}

export const toNews = (r) => ({ id: r.id, text: r.text, place: r.place, weight: r.weight, far: r.far === 1, gameDay: r.game_day });
export const toStory = (r) => ({ knows: r.knows, gameDay: r.game_day });

// The world must be this player's. It may be asleep (the player has left): the
// last things that happened are often told on the way out.
async function ownWorld(env, path, sessionId, playerId) {
  const session = await env.DB.prepare('SELECT player_id FROM sessions WHERE id = ?').bind(sessionId).first();
  if (!session) return json({ error: 'session_not_found' }, 404);
  if (session.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', path, sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }
  return null;
}

// ---------------------------------------------------------------------------
// POST /world/event
// ---------------------------------------------------------------------------

export async function handleWorldEvent(env, body, path) {
  const checked = validateNewsRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, kind, title, text, place, weight, far, gameDay } = checked.value;

  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;
  if (!(await takeAllowance(env, `w:${playerId}`, { daily: NEWS_LIMITS.perDay }))) {
    return json({ error: 'rate_limited', reason: 'news_daily' }, 429);
  }

  const done = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO happenings (session_id, kind, title, text, place, weight, far, game_day, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    ).bind(sessionId, kind, title, text, place, weight, far ? 1 : 0, gameDay, Date.now()),
    // A world keeps its newest news; the oldest small things fall out.
    env.DB.prepare(
      `DELETE FROM happenings WHERE session_id = ? AND id NOT IN
         (SELECT id FROM happenings WHERE session_id = ? ORDER BY id DESC LIMIT ?)`,
    ).bind(sessionId, sessionId, NEWS_LIMITS.kept),
  ]);
  return json({ ok: true, id: done[0].results[0].id });
}

// ---------------------------------------------------------------------------
// POST /world/story   A checkpoint is reached once. Sending it again changes nothing.
// ---------------------------------------------------------------------------

export async function handleStory(env, body, path) {
  const checked = validateStoryRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, checkpoint, title, knows, gameDay } = checked.value;

  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;

  const row = await env.DB.prepare(
    `INSERT INTO story (session_id, checkpoint, title, knows, game_day, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id, checkpoint) DO NOTHING RETURNING id`,
  ).bind(sessionId, checkpoint, title, knows, gameDay, Date.now()).first();
  return json({ ok: true, new: row !== null });
}

// ---------------------------------------------------------------------------
// POST /world/history
// ---------------------------------------------------------------------------

export async function handleHistory(env, body, path) {
  const checked = validateHistoryRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId } = checked.value;

  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;

  const [events, story] = (await env.DB.batch([
    env.DB.prepare(
      `SELECT id, kind, title, text, place, weight, far, game_day FROM happenings
       WHERE session_id = ? ORDER BY id DESC LIMIT ?`,
    ).bind(sessionId, NEWS_LIMITS.history),
    env.DB.prepare('SELECT checkpoint, title, game_day FROM story WHERE session_id = ? ORDER BY id').bind(sessionId),
  ])).map((r) => r.results);

  return json({
    events: events.map((r) => ({
      id: r.id, kind: r.kind, title: r.title, text: r.text, place: r.place, weight: r.weight, far: r.far === 1, gameDay: r.game_day,
    })),
    story: story.map((r) => ({ checkpoint: r.checkpoint, title: r.title, gameDay: r.game_day })),
  });
}

// ---------------------------------------------------------------------------
// POST /npc/gone   A villager is dead and buried. The others keep the name, and
// know it. Returns { ok, new }. Nothing of the dead one's is deleted.
// ---------------------------------------------------------------------------

export async function handleGone(env, body, path) {
  const checked = validateGoneRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, npcId, gameDay } = checked.value;

  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;
  const npc = await env.DB.prepare('SELECT npc_id FROM npcs WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId).first();
  if (!npc) return json({ error: 'npc_not_found' }, 404);

  const done = await env.DB.prepare(
    'INSERT INTO gone (session_id, npc_id, game_day, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(session_id, npc_id) DO NOTHING',
  ).bind(sessionId, npcId, gameDay, Date.now()).run();
  return json({ ok: true, new: done.meta.changes > 0 });
}

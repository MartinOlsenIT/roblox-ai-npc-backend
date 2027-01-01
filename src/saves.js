// Saves: a player may have several worlds, one for each save in the game.
//
// A session IS one save's world. The game names it "s_<playerId>" for a player's
// first save and "s_<playerId>_<n>" for later ones ("s_<playerId>_0" is a scratch
// world, used when the game could not read which save the player is in). A save
// number is never used twice by the game, so a deleted save can never come back
// as somebody else's memories.
//
// Two things live here:
//   sessionFitsPlayer   a new world whose id begins "s_" must carry its owner's id
//   handleSessionForget POST /session/forget: the player deleted that save

import { validateId } from './lib.js';
import { json, badRequest, logSecurity } from './common.js';

// Every table that holds something of one world, by its session_id column.
// test/worker-saves.test.js reads schema.sql and fails when a table with a
// session_id column is missing here (or in LEFT_ALONE below).
export const WORLD_TABLES = [
  'npcs', 'turns', 'memories', 'minds', 'tellings', 'prayers', 'prayer_counts', 'prayer_echoes', 'faith', 'talks',
  'happenings', 'story', 'places', 'gone', 'beliefs', 'nights', 'gatherings', 'pages', 'sagas', 'errands', 'regards',
  'story_errands', 'story_errand_ends', 'kept', 'village', 'deaths', 'accusations', 'evenings', 'stones',
];

// Tables with a session_id column that a forgotten save leaves as they are: the
// owner's log of things worth a look (it says who and when, never what was said).
export const LEFT_ALONE = ['security_log'];

// Is this id right for a world that does not exist yet? Old worlds are never asked.
export function sessionFitsPlayer(sessionId, playerId) {
  if (typeof sessionId !== 'string' || typeof playerId !== 'string') return false;
  if (!sessionId.startsWith('s_')) return true;
  return sessionId === `s_${playerId}` || sessionId.startsWith(`s_${playerId}_`);
}

// ---------------------------------------------------------------------------
// POST /session/forget   The player deleted a save in the game (and was asked
// twice there). Everything that world held goes, and the world itself. It works
// on a world that has ended, and a world that is not there is not an error:
// the game may ask again after a failed try. It cannot be undone.
// ---------------------------------------------------------------------------

export async function handleSessionForget(env, body, path) {
  if (!body || typeof body !== 'object') return badRequest(env, path, 'body must be an object', body);
  const { sessionId, playerId } = body;
  if (!validateId(sessionId) || !validateId(playerId)) return badRequest(env, path, 'bad id', body);

  const session = await env.DB.prepare('SELECT player_id FROM sessions WHERE id = ?').bind(sessionId).first();
  if (!session) return json({ ok: true, found: false });
  if (session.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', 'session forget', sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }

  await env.DB.batch([
    ...WORLD_TABLES.map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE session_id = ?`).bind(sessionId)),
    // (the world's own counters of thoughts: the same rows that /session/end takes. The player's own limits stay.)
    env.DB.prepare('DELETE FROM rate_limits WHERE substr(key, 1, ?) = ?').bind(sessionId.length + 3, `t:${sessionId}:`),
    env.DB.prepare('DELETE FROM sessions WHERE id = ? AND player_id = ?').bind(sessionId, playerId),
  ]);
  await logSecurity(env, 'save_forgotten', 'the player deleted this save', sessionId, playerId);
  return json({ ok: true, found: true });
}

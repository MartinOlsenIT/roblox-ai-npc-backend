// POST /god/voice   A god speaks inside one head or many, or comes in a dream (the words and the rules: voices.js).

import { namer } from './lib.js';
import { json, badRequest, takeAllowance, logSecurity, WHILE_HERE } from './common.js';
import { NEWS_LIMITS } from './news.js';
import { VOICE, VOICE_EVENTS, validateVoiceRequest, voiceNote, voiceNews } from './voices.js';

export async function handleVoice(env, body, path) {
  const checked = validateVoiceRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, god, how, to, words, gameDay, from, awake } = checked.value;

  const session = await env.DB.prepare('SELECT player_id, ended_at FROM sessions WHERE id = ?').bind(sessionId).first();
  if (!session) return json({ error: 'session_not_found' }, 404);
  if (session.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', path, sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }
  if (session.ended_at !== null) return json({ error: 'session_over' }, 409);
  if (!(await takeAllowance(env, `gv:${playerId}`, { daily: VOICE.daily, cooldownMs: Number(env.VOICE_COOLDOWN_MS ?? VOICE.cooldownMs) }))) {
    return json({ error: 'rate_limited', reason: 'voice' }, 429);
  }

  // Who can hear: the living of this world (the dead and the buried hear nothing).
  const [npcRows, goneRows] = (await env.DB.batch([
    env.DB.prepare('SELECT npc_id FROM npcs WHERE session_id = ?').bind(sessionId),
    env.DB.prepare('SELECT npc_id FROM gone WHERE session_id = ?').bind(sessionId),
  ])).map((r) => r.results);
  const gone = new Set(goneRows.map((r) => r.npc_id));
  const living = npcRows.map((r) => r.npc_id).filter((id) => !gone.has(id));
  const heard = (to === 'all' ? living : to.filter((id) => living.includes(id))).slice(0, VOICE.hearersMax);
  if (heard.length === 0) return json({ ok: true, told: 0, heard: [] });

  const many = heard.length >= VOICE.many;
  const name = namer({ playerId })(god);
  const note = voiceNote({ god: name, how, words, many, from, awake });
  const now = Date.now();
  const statements = heard.map((npcId) => env.DB.prepare(
    // (sent twice in a row in the same words, it is one memory. The same words again after other words are a new one:
    // "come", "go home", "come" must end with "come", since the thought reads the newest)
    `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
     SELECT ?, ?, 'chat', ?, ?, 'curious', ?, ?, ?, ? ${WHILE_HERE}
       AND NOT EXISTS (SELECT 1 FROM memories WHERE note = ? AND id = (
         SELECT MAX(id) FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'chat' AND game_day = ? AND event_type IN ('god_voice', 'god_dream')))`,
  ).bind(sessionId, npcId, god, VOICE_EVENTS[how], VOICE.weight, note, gameDay, now, sessionId, note, sessionId, npcId, gameDay));
  // (once a game day for each god and way: the look goes through the ten newest happenings only)
  if (many) {
    const news = voiceNews({ god: name, how });
    statements.push(env.DB.prepare(
      `INSERT INTO happenings (session_id, kind, title, text, place, weight, far, game_day, created_at)
       SELECT ?, 'omen', ?, ?, '', ?, 0, ?, ? ${WHILE_HERE}
         AND NOT EXISTS (SELECT 1 FROM (SELECT title, game_day FROM happenings WHERE session_id = ? ORDER BY id DESC LIMIT 10)
                         WHERE game_day = ? AND title = ?)`,
    ).bind(sessionId, news.title.slice(0, NEWS_LIMITS.title), news.text.slice(0, NEWS_LIMITS.text), NEWS_LIMITS.great, gameDay, now, sessionId, sessionId, gameDay, news.title.slice(0, NEWS_LIMITS.title)));
  }
  await env.DB.batch(statements);
  return json({ ok: true, told: heard.length, heard, many });
}

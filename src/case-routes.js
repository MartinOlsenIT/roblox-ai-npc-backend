// The night walker's case, where it touches the database (case.js holds the rules and the wording).
//
//   POST /world/accuse     { sessionId, playerId, gameDay, accused, proofs: [words] }              -> { ok, id }   a thing is called
//   POST /world/judged     { sessionId, playerId, gameDay, id, verdict, truth, stances: {npcId: ..} } -> { ok }    the game's own verdict
//   POST /world/sentence   { sessionId, playerId, gameDay, id, ending, pardon: [npcId] }            -> { ok }      what was done with the guilty one
//
// Rare (once or twice an evening), no AI call in any of them, and every word is the game's or this repository's own.

import { json, badRequest } from './common.js';
import { namer } from './lib.js';
import { ownWorld } from './world-routes.js';
import { NEWS_LIMITS } from './news.js';
import { validateAccuse, validateJudged, validateSentence, toAccusation, judgedMemories, accusedKeeps, pardonKeeps, judgedNews, CASE } from './case.js';

export async function handleAccuse(env, body, path) {
  const checked = validateAccuse(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, gameDay, accused, proofs } = checked.value;
  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;
  const there = await env.DB.prepare(
    'SELECT npc_id FROM npcs WHERE session_id = ? AND npc_id = ? AND NOT EXISTS (SELECT 1 FROM gone WHERE session_id = ? AND npc_id = ?)',
  ).bind(sessionId, accused, sessionId, accused).first();
  if (!there) return json({ error: 'npc_not_found' }, 404);
  const now = Date.now();
  // (one gathering at a time, as everywhere)
  const made = await env.DB.prepare(
    `INSERT INTO gatherings (session_id, kind, about, game_day, state, created_at) SELECT ?, 'thing', ?, ?, 'called', ?
     WHERE NOT EXISTS (SELECT 1 FROM gatherings WHERE session_id = ? AND state = 'called') RETURNING id`,
  ).bind(sessionId, accused, gameDay, now, sessionId).first();
  if (!made) return json({ error: 'busy' }, 409);
  await env.DB.prepare('INSERT INTO accusations (session_id, gathering_id, accused, accuser, proofs, game_day, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(sessionId, made.id, accused, playerId, JSON.stringify(proofs), gameDay, now).run();
  return json({ ok: true, id: made.id });
}

const accusationOf = (env, sessionId, id) => env.DB.prepare(
  'SELECT gathering_id, accused, accuser, proofs, verdict, truth, ending FROM accusations WHERE session_id = ? AND gathering_id = ?',
).bind(sessionId, id).first();
const namesOf = async (env, sessionId) => Object.fromEntries(
  (await env.DB.prepare('SELECT npc_id, name FROM npcs WHERE session_id = ?').bind(sessionId).all()).results.map((r) => [r.npc_id, r.name]),
);
const remember = (env, sessionId, npcId, m, type, gameDay, now) => env.DB.prepare(
  `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
   SELECT ?, ?, 'game', ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM gone WHERE session_id = ? AND npc_id = ?)`,
).bind(sessionId, npcId, m.about, type, m.mood, m.importance, m.note, gameDay, now, sessionId, npcId);

export async function handleJudged(env, body, path) {
  const checked = validateJudged(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, gameDay, id, verdict, truth, stances } = checked.value;
  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;
  const row = await accusationOf(env, sessionId, id);
  if (!row) return json({ error: 'gathering_not_found' }, 404);
  const names = await namesOf(env, sessionId);
  const there = stances.filter(([npcId]) => Object.hasOwn(names, npcId) && npcId !== row.accused);
  // A thing that nobody came to settles nothing.
  const word = there.length > 0 ? verdict : '';
  const closed = await env.DB.prepare("UPDATE gatherings SET state = 'over', verdict = ?, present = ? WHERE session_id = ? AND id = ? AND state = 'called' RETURNING id")
    .bind(word, there.length, sessionId, id).first();
  if (!closed) return json({ ok: true, again: true });
  if (!word) return json({ ok: true, verdict: null });
  const nameOf = namer({ playerId, names });
  const t = { who: nameOf(row.accused), by: nameOf(row.accuser), accused: row.accused, accuser: row.accuser, verdict, truth };
  const now = Date.now();
  const news = judgedNews(t);
  const count = (s) => there.filter(([, x]) => x === s).length;
  await env.DB.batch([
    env.DB.prepare('UPDATE accusations SET verdict = ?, truth = ?, against = ?, stood_for = ? WHERE session_id = ? AND gathering_id = ?')
      .bind(verdict, truth ? 1 : 0, count('against'), count('for'), sessionId, id),
    ...there.flatMap(([npcId, stance]) => judgedMemories({ ...t, stance }).map((m) => remember(env, sessionId, npcId, m, 'gathering', gameDay, now))),
    remember(env, sessionId, row.accused, { about: row.accuser, ...accusedKeeps(t) }, 'gathering', gameDay, now),
    env.DB.prepare("INSERT INTO happenings (session_id, kind, title, text, place, weight, far, game_day, created_at) VALUES (?, ?, ?, ?, '', ?, 0, ?, ?)")
      .bind(sessionId, news.kind, capital(news.title).slice(0, NEWS_LIMITS.title), capital(news.text).slice(0, NEWS_LIMITS.text), news.weight, gameDay, now),
  ]);
  return json({ ok: true, verdict });
}

export async function handleSentence(env, body, path) {
  const checked = validateSentence(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, gameDay, id, ending, pardon } = checked.value;
  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;
  const done = await env.DB.prepare("UPDATE accusations SET ending = ? WHERE session_id = ? AND gathering_id = ? AND verdict = 'outlawed' AND ending = '' RETURNING accuser")
    .bind(ending, sessionId, id).first();
  if (!done) return json({ ok: true, again: true });
  const now = Date.now();
  const by = namer({ playerId })(done.accuser);
  // Whoever was outlawed for it before, and was not the one, is inside the law again. Only those the thing did outlaw for this.
  const freed = pardon.length === 0 ? [] : (await env.DB.prepare(
    `SELECT gathering_id, accused FROM accusations WHERE session_id = ? AND verdict = 'outlawed' AND truth = 0 ORDER BY gathering_id DESC LIMIT ${CASE.kept}`,
  ).bind(sessionId).all()).results.filter((r) => pardon.includes(r.accused));
  if (freed.length) {
    await env.DB.batch(freed.flatMap((r) => [
      env.DB.prepare("UPDATE gatherings SET verdict = 'cleared' WHERE session_id = ? AND id = ?").bind(sessionId, r.gathering_id),
      env.DB.prepare("UPDATE accusations SET verdict = 'cleared' WHERE session_id = ? AND gathering_id = ?").bind(sessionId, r.gathering_id),
      remember(env, sessionId, r.accused, { about: done.accuser, ...pardonKeeps({ by }) }, 'gathering', gameDay, now),
    ]));
  }
  return json({ ok: true, freed: freed.map((r) => r.accused) });
}
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// For a thought, when a thing over a villager is called or is the last one held: the accusations it may be about.
export const accusationsFor = async (env, sessionId) => (await env.DB.prepare(
  `SELECT gathering_id, accused, accuser, proofs, verdict, truth, ending FROM accusations WHERE session_id = ? ORDER BY gathering_id DESC LIMIT ${CASE.kept}`,
).bind(sessionId).all().catch(() => ({ results: [] }))).results.map(toAccusation);

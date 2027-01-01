// Errands a villager makes up for the story screen (the rules and the form are in story-errands.js).
//
//   /story/errand          the game asks one villager for an errand, with the menu of what it may use  (calls Claude)
//   /story/errand/judged   the game says whether it took the errand, or why it turned it down
//
// What is kept of an errand is its name, its opening words, the kinds of its steps and what it cost: enough for the owner's
// page and for the villager to remember what they asked. The errand itself lives in the game's own save.

import { json, badRequest, logSecurity, loadNpc, toMemory, takeAllowance, askCharacter, monthIsSpent, usualModel } from './common.js';
import { pickMemories, memoryLine, namer, noTags } from './lib.js';
import { cutAtWord } from './minds.js';
import { regardLine } from './errands.js';
import {
  ERRAND, validateErrandAsk, validateErrandJudged, validateErrandEnded, storyErrandTool, buildErrandContent, sanitizeStoryErrand,
  errandCast, errandEndMemories,
} from './story-errands.js';

// ---------------------------------------------------------------------------
// POST /story/errand
// ---------------------------------------------------------------------------

export async function handleStoryErrand(env, body, path) {
  const checked = validateErrandAsk(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, npcId, gameDay, menu } = checked.value;

  const npc = await loadNpc(env, sessionId, npcId);
  if (!npc) return json({ error: 'npc_not_found' }, 404);
  if (npc.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', `story errand ${npcId}`, sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }
  if (npc.ended_at !== null) return json({ error: 'session_over' }, 409);
  if (await monthIsSpent(env)) return json({ error: 'budget_spent' }, 503);
  if (!(await takeAllowance(env, `se:${playerId}`, { daily: ERRAND.tries }))) return json({ error: 'rate_limited' }, 429);

  const [memoryRows, mind, regard, nameRows] = await Promise.all([
    env.DB.prepare(
      `SELECT id, about, event_type, mood, importance, note, game_day FROM memories
       WHERE session_id = ? AND npc_id = ? ORDER BY importance DESC, id DESC LIMIT 40`,
    ).bind(sessionId, npcId).all(),
    env.DB.prepare('SELECT mood, thought FROM minds WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId).first(),
    env.DB.prepare('SELECT level FROM regards WHERE session_id = ? AND npc_id = ? AND about = ?').bind(sessionId, npcId, playerId).first().catch(() => null),
    env.DB.prepare('SELECT npc_id, name, core FROM npcs WHERE session_id = ?').bind(sessionId).all(),
  ]);
  const nameOf = namer({ playerId, names: Object.fromEntries(nameRows.results.map((r) => [r.npc_id, r.name])) });
  const memories = pickMemories(memoryRows.results.map(toMemory), { aboutId: playerId, today: gameDay, limit: ERRAND.memories });
  const lines = [];
  if (mind) lines.push(`Your mood now: ${mind.mood}.${mind.thought ? ` What you last thought, and nobody heard: "${noTags(mind.thought).replace(/"/g, "'")}"` : ''}`);
  if (regard) lines.push(regardLine(regard.level));
  if (memories.length) lines.push('What you remember:', ...memories.map((m) => memoryLine(m, nameOf)));

  // What the game has told each of the people on the menu of their own kin (its own fixed words, from their registered core),
  // so that the errand does not make strangers of a man and his wife.
  const onMenu = new Set(menu.people.map((p) => p.name));
  const kin = {};
  for (const r of nameRows.results) {
    if (!onMenu.has(r.name) || r.npc_id === npcId) continue;
    let family = '';
    try { family = JSON.parse(r.core || '{}').family; } catch { family = ''; }
    if (typeof family === 'string' && family.trim()) kin[r.name] = cutAtWord(family.trim(), ERRAND.kin);
  }

  const wordsFor = (again) => buildErrandContent({ menu, gameDay, name: npc.name, lines, kin, again });
  const usual = usualModel(env);
  const wanted = env.ERRAND_MODEL || usual;
  // Asked once more when what came back cannot be used; the second time always of the usual model, which is quick and cheap.
  const spent = { microUsd: 0 };
  // An answer that can be run but has a flaw a word can mend (cut off, a season) is kept, and a better one asked for once.
  let made = null;
  let model = wanted;
  let spare = null;
  const turnedDown = [];
  // (three askings at the most: the wanted model once, then the usual one, which is quick and costs next to nothing)
  for (const m of [wanted, usual, usual]) {
    const input = await askCharacter(env, {
      npc, world: sessionId, messages: [{ role: 'user', content: wordsFor(turnedDown.at(-1) || '') }], tool: 'story_errand', only: storyErrandTool(), purpose: 'errand',
      room: ERRAND.room, model: m === usual ? null : m, spent,
    });
    const result = input ? sanitizeStoryErrand(input, menu) : { ok: false, why: 'no_answer' };
    if (result.ok && !result.flaws.length) { made = result; model = m; break; }
    if (result.ok) {
      if (spare && spare.result.flaws.length <= result.flaws.length) break;
      spare = { result, model: m };
      turnedDown.push(result.flaws[0]);
    } else turnedDown.push(result.why);
  }
  if (!made && spare) { made = spare.result; model = spare.model; }
  if (!made) {
    // Why, as a fixed key: never the words themselves.
    console.error('story errand could not be used', turnedDown.join(','));
    return json({ error: 'ai_unavailable', why: turnedDown }, 502);
  }

  const row = await env.DB.prepare(
    `INSERT INTO story_errands (session_id, npc_id, game_day, title, blurb, shape, model, state, micro_usd, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'written', ?, ?) RETURNING id`,
  ).bind(sessionId, npcId, gameDay, made.errand.title, made.errand.blurb, made.shape, model, spent.microUsd, Date.now()).first();
  // Who speaks in it, kept until the game says how it ended (then each of them remembers their part).
  const ids = Object.fromEntries(nameRows.results.map((r) => [r.name, r.npc_id]));
  await env.DB.prepare("INSERT INTO story_errand_ends (errand_id, session_id, parts, state) VALUES (?, ?, ?, 'open')")
    .bind(row.id, sessionId, JSON.stringify(errandCast(made.errand, ids))).run();
  // (which model wrote it and what it cost: for whoever tries the models against each other; the game reads neither)
  return json({ errand: made.errand, errandId: row.id, wroteWith: model, microUsd: spent.microUsd });
}

// ---------------------------------------------------------------------------
// POST /story/errand/judged
// ---------------------------------------------------------------------------

export async function handleStoryErrandJudged(env, body, path) {
  const checked = validateErrandJudged(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, errandId, taken, why } = checked.value;

  const session = await env.DB.prepare('SELECT player_id, ended_at FROM sessions WHERE id = ?').bind(sessionId).first();
  if (!session || session.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', 'story errand judged', sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }
  // One statement decides it: reported twice, it is judged (and remembered) once.
  const row = await env.DB.prepare(
    "UPDATE story_errands SET state = ?, why = ? WHERE id = ? AND session_id = ? AND state = 'written' RETURNING npc_id, title, blurb, game_day",
  ).bind(taken ? 'taken' : 'turned_down', why, errandId, sessionId).first();
  if (!row) return json({ recorded: false });
  // The villager knows what they asked for, when the newcomer next speaks with them. (Written from what they remember of
  // talks, so it goes the way of those memories when the session ends.)
  if (taken && session.ended_at === null) {
    await env.DB.prepare(
      `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
       VALUES (?, ?, 'chat', ?, 'asked_errand', 'calm', 6, ?, ?, ?)`,
    ).bind(sessionId, row.npc_id, playerId, `I asked the newcomer to do something for me ("${row.title}"): ${row.blurb}`, row.game_day, Date.now()).run();
  }
  return json({ recorded: true });
}

// ---------------------------------------------------------------------------
// POST /story/errand/ended
// ---------------------------------------------------------------------------

export async function handleStoryErrandEnded(env, body, path) {
  const checked = validateErrandEnded(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, errandId, option, gameDay } = checked.value;

  const session = await env.DB.prepare('SELECT player_id, ended_at FROM sessions WHERE id = ?').bind(sessionId).first();
  if (!session || session.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', 'story errand ended', sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }
  // Only an errand the game took can end, and it ends once: one statement decides it.
  const errand = await env.DB.prepare(
    `SELECT e.npc_id, e.title, e.game_day, n.name FROM story_errands e JOIN npcs n ON n.session_id = e.session_id AND n.npc_id = e.npc_id
     WHERE e.id = ? AND e.session_id = ? AND e.state = 'taken'`,
  ).bind(errandId, sessionId).first();
  if (!errand) return json({ recorded: false });
  const end = await env.DB.prepare(
    "UPDATE story_errand_ends SET state = 'ended', option = ?, ended_at = ? WHERE errand_id = ? AND session_id = ? AND state = 'open' RETURNING parts",
  ).bind(option, Date.now(), errandId, sessionId).first();
  if (!end) return json({ recorded: false });
  if (session.ended_at !== null) return json({ recorded: true, remembered: 0 });

  let cast = { options: [], parts: [] };
  try { cast = JSON.parse(end.parts); } catch { /* (kept as nobody's part) */ }
  const memories = errandEndMemories({ cast, option, askerId: errand.npc_id, askerName: errand.name, title: errand.title });
  const day = gameDay ?? errand.game_day;
  // (AI text written from what they remember of talks: source 'chat', so it goes the way of those memories at the session's end)
  await env.DB.batch(memories.map((m) => env.DB.prepare(
    `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
     VALUES (?, ?, 'chat', ?, ?, 'calm', ?, ?, ?, ?)`,
  ).bind(sessionId, m.npcId, playerId, m.type, m.importance, m.note, day, Date.now())));
  return json({ recorded: true, remembered: memories.length });
}

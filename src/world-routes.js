// The world's own memory: what has happened, and how far the story has come.
// The rules are in news.js; this file reads and writes the database.
//
//   /world/event     the game says that something happened that people talk about
//   /world/story     the player passed a checkpoint of the story
//   /world/history   everything so far, for the game's history tab and story bar
//   /npc/gone        a villager is dead and buried
//   /world/gathering the game has held a gathering the backend called, and says who was there
//   /world/book      the pages the keepers have written
//   /world/telling   the player's whole saga, told at the end (the only one here that calls Claude)
//
// None of the others call Claude. The news reaches the villagers through
// /npc/think and /npc/message, which read it with worldStatements below.

import { json, badRequest, logSecurity, takeAllowance, askCharacter, monthIsSpent, WHILE_HERE } from './common.js';
import { madeOf, namer } from './lib.js';
import { GATHER, validateGatheringRequest, toGathering, stanceOf, verdictOf, gatherMemory, gatherNews } from './gatherings.js';
import { HATE, accusedMemory } from './feuds.js';
import { BOOK, toPage } from './book.js';
import { TELLING, validateTellingRequest, buildTellingContent, sanitizeTelling, tellingShape, toTelling } from './telling.js';
import { standingOf, reputeStatements } from './repute.js';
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
// The dead of a world, with how each died where the game has said so (deaths.js).
export const goneStatement = (env, sessionId) => env.DB.prepare(
  `SELECT g.npc_id, g.game_day, d.how, d.killer, d.created_at AS died_at FROM gone g LEFT JOIN deaths d ON d.session_id = g.session_id AND d.npc_id = g.npc_id
   WHERE g.session_id = ?`,
).bind(sessionId);

// A world's people, each with the game day of their last thought (null when they have none that is kept).
export const peopleStatement = (env, sessionId) => env.DB.prepare(
  `SELECT n.npc_id, n.name, n.core, m.game_day AS thought_day FROM npcs n
   LEFT JOIN minds m ON m.session_id = n.session_id AND m.npc_id = n.npc_id WHERE n.session_id = ?`,
).bind(sessionId);

// One a god made is not saved by the game: when the server closes they are simply gone, and nothing says so.
// So such a one counts among the living only for a few game days after they were made or last thought.
export const MADE_LINGER_DAYS = 3;

// Everybody but the one who is asked, with what they do. The buried are kept,
// marked, and last: people still speak of them. today: the game day, when it is known.
export function otherPeople(npcRows, npcId, goneRows = [], today = null) {
  const buried = new Map(goneRows.map((r) => [r.npc_id, r]));
  return npcRows.filter((r) => r.npc_id !== npcId).map((r) => {
    let core = {};
    try { core = JSON.parse(r.core) || {}; } catch { /* a core that cannot be read says nothing */ }
    const grave = buried.get(r.npc_id);
    const gone = Boolean(grave);
    const made = madeOf(core);
    if (made && !gone && Number.isInteger(today)) {
      const heard = Math.max(made.day === null ? -Infinity : made.day, Number.isInteger(r.thought_day) ? r.thought_day : -Infinity);
      if (heard < today - MADE_LINGER_DAYS) return null;
    }
    return {
      id: r.npc_id, name: r.name, gone, made: madeOf(core), job: typeof core.job === 'string' ? core.job : '',
      // (how and when, where the game has said how: deaths.js)
      died: grave && typeof grave.how === 'string' ? { day: grave.game_day, how: grave.how } : null,
      worksAt: !gone && typeof core.works_at === 'string' ? core.works_at : '',
    };
  }).filter(Boolean).sort((a, b) => Number(a.gone) - Number(b.gone));
}

export const toNews = (r) => ({ id: r.id, text: r.text, place: r.place, weight: r.weight, far: r.far === 1, gameDay: r.game_day });
export const toStory = (r) => ({ knows: r.knows, gameDay: r.game_day });

// The world must be this player's. It may be asleep (the player has left): the
// last things that happened are often told on the way out.
export async function ownWorld(env, path, sessionId, playerId) {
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
// POST /world/book   { sessionId, playerId }
// The pages the keepers of this world have written, oldest first: the present
// (verses and entries) and the future (foretellings). AI text: the game shows
// it through Roblox's text filter, like any spoken line. No AI call here.
export async function handleBook(env, body, path) {
  const checked = validateHistoryRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId } = checked.value;

  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;

  const rows = await env.DB.prepare(
    `SELECT p.id, p.part, p.keeper, p.title, p.text, p.game_day, n.name FROM pages p
     LEFT JOIN npcs n ON n.session_id = p.session_id AND n.npc_id = p.npc_id
     WHERE p.session_id = ? AND p.text != '' ORDER BY p.id DESC LIMIT ?`,
  ).bind(sessionId, BOOK.pagesOut).all();
  return json({ pages: rows.results.map(toPage).reverse() });
}

// ---------------------------------------------------------------------------
// POST /world/telling   The player has ended the world's story: the skald tells
// them their whole saga in three parts (telling.js). One call to Claude, larger
// than the others. Stored: asking again the same game day gives the same
// telling and costs nothing. Returns { title, by, gameDay, parts, again }.
// ---------------------------------------------------------------------------

// The one who tells when the world has no skald of its own.
const A_SKALD = { npc_id: '', name: 'the skald', kind: 'mortal', core: JSON.stringify({ job: 'skald', keeper: 'skald', personality: 'grave, sure of voice, fond of a well-made line' }) };

export async function handleTelling(env, body, path) {
  const checked = validateTellingRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, gameDay, own, past } = checked.value;

  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;

  const told = await env.DB.prepare("SELECT * FROM sagas WHERE session_id = ? AND title != '' ORDER BY game_day DESC, id DESC LIMIT 1").bind(sessionId).first();
  const again = () => json({ ...toTelling(told), again: true });
  if (told && told.game_day >= gameDay) return again();
  // No money or too many asked for today: the telling they have already, if any.
  if (await monthIsSpent(env)) return told ? again() : json({ error: 'budget_spent' }, 503);
  // (three new tellings in a real day; a try that failed is not one of them, so nobody is shut out at the very end by a bad answer)
  const today = await env.DB.prepare("SELECT COUNT(*) AS n FROM sagas WHERE session_id = ? AND title != '' AND created_at > ?").bind(sessionId, Date.now() - 86_400_000).first();
  if (today.n >= TELLING.daily || !(await takeAllowance(env, `tl:${playerId}`, { daily: TELLING.tries }))) return told ? again() : json({ error: 'rate_limited' }, 429);

  // Begun first, empty, and only one request can begin it: two at once do not both pay.
  const begun = await env.DB.prepare(
    `INSERT INTO sagas (session_id, game_day, created_at) SELECT ?, ?, ? ${WHILE_HERE} ON CONFLICT(session_id, game_day) DO NOTHING RETURNING id`,
  ).bind(sessionId, gameDay, Date.now(), sessionId).all();
  if (begun.results.length === 0) return json({ error: 'being_told' }, 409);
  const id = begun.results[0].id;

  const [npcRows, goneRows, eventRows, pageRows, reputeRows, reputeBeliefRows] = (await env.DB.batch([
    env.DB.prepare('SELECT npc_id, name, kind, core FROM npcs WHERE session_id = ?').bind(sessionId),
    env.DB.prepare('SELECT npc_id FROM gone WHERE session_id = ?').bind(sessionId),
    env.DB.prepare('SELECT id, text, game_day FROM happenings WHERE session_id = ? ORDER BY weight DESC, id DESC LIMIT ?').bind(sessionId, TELLING.eventsIn),
    env.DB.prepare(
      `SELECT p.id, p.part, p.keeper, p.title, p.text, p.game_day, n.name FROM pages p
       LEFT JOIN npcs n ON n.session_id = p.session_id AND n.npc_id = p.npc_id
       WHERE p.session_id = ? AND p.text != '' ORDER BY p.id DESC LIMIT ?`,
    ).bind(sessionId, TELLING.pagesIn),
    ...reputeStatements(env, sessionId, playerId, gameDay),
  ])).map((r) => r.results);
  const dead = new Set(goneRows.map((r) => r.npc_id));
  const keeperOfRow = (r) => { try { return JSON.parse(r.core).keeper; } catch { return null; } };
  const skald = npcRows.filter((r) => !dead.has(r.npc_id) && keeperOfRow(r) === 'skald').at(-1) || A_SKALD;
  const standing = standingOf(reputeRows, reputeBeliefRows);

  const content = buildTellingContent({
    today: gameDay, own, past, view: standing ? standing.word : '',
    events: eventRows.sort((a, b) => a.id - b.id).map((r) => ({ text: r.text, gameDay: r.game_day })),
    pages: pageRows.map(toPage).reverse(),
  });
  // Asked once more when what came back cannot be used: this is the end of a long game, and it should not fail on one bad answer.
  let telling = null;
  const refusedAs = [];
  for (let attempt = 1; attempt <= 2 && !telling; attempt++) {
    const input = await askCharacter(env, { npc: skald, world: sessionId, messages: [{ role: 'user', content }], tool: 'npc_telling', purpose: 'telling', room: TELLING.room });
    telling = sanitizeTelling(input);
    if (!telling) {
      refusedAs.push(tellingShape(input));
      console.error('telling refused', `attempt=${attempt}`, refusedAs.at(-1));
    }
  }
  if (!telling) {
    // (nothing usable came back: the empty row goes, and the game may ask again)
    await env.DB.prepare("DELETE FROM sagas WHERE id = ? AND title = ''").bind(id).run();
    // (how long each piece of the refused answers was: numbers only, for whoever looks into it)
    return json({ error: 'ai_unavailable', refused: refusedAs }, 502);
  }
  const by = skald.npc_id ? skald.name : '';
  await env.DB.prepare('UPDATE sagas SET npc_id = ?, teller = ?, title = ?, origin = ?, days = ?, ending = ? WHERE id = ?')
    .bind(skald.npc_id, by, telling.title, telling.origin, telling.days, telling.ending, id).run();
  return json({ ...toTelling({ ...telling, teller: by, game_day: gameDay }), again: false });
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

// ---------------------------------------------------------------------------
// Gatherings (gatherings.js). The backend calls one in /npc/think; the game holds it.
// ---------------------------------------------------------------------------

// What a thought asks: the last gatherings of this world, and whom it has buried when.
// (The newest wrong anybody saw the one from outside do comes with the village's view of them: repute.js.)
export function gatheringStatements(env, sessionId) {
  return [
    env.DB.prepare('SELECT id, kind, about, game_day, state, verdict, created_at FROM gatherings WHERE session_id = ? ORDER BY id DESC LIMIT 8').bind(sessionId),
    env.DB.prepare('SELECT npc_id, game_day FROM gone WHERE session_id = ? ORDER BY game_day DESC LIMIT 6').bind(sessionId),
  ];
}

// POST /world/gathering   { sessionId, playerId, id, present: [npcId], gameDay }
// It is over. For the thing, the verdict is what those who stood there hold, each from their own memories.
export async function handleGathering(env, body, path) {
  const checked = validateGatheringRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, id, present, gameDay } = checked.value;

  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;
  const row = await env.DB.prepare('SELECT id, kind, about, game_day, state, verdict FROM gatherings WHERE session_id = ? AND id = ?').bind(sessionId, id).first();
  if (!row) return json({ error: 'gathering_not_found' }, 404);
  const g = toGathering(row);
  if (g.state !== 'called') return json({ ok: true, kind: g.kind, verdict: g.verdict || null, again: true });

  const [npcRows, moodRows, beliefRows] = (await env.DB.batch([
    env.DB.prepare('SELECT npc_id, name FROM npcs WHERE session_id = ?').bind(sessionId),
    env.DB.prepare(
      `SELECT npc_id, mood, SUM(importance) AS weight FROM memories
       WHERE session_id = ? AND about = ? AND game_day >= ? GROUP BY npc_id, mood`,
    ).bind(sessionId, g.about, gameDay - 10),
    env.DB.prepare('SELECT npc_id, mood, 8 AS weight FROM beliefs WHERE session_id = ? AND about = ?').bind(sessionId, g.about),
  ])).map((r) => r.results);
  const names = Object.fromEntries(npcRows.map((r) => [r.npc_id, r.name]));
  const there = present.filter((npcId) => Object.hasOwn(names, npcId) && npcId !== g.about);
  const who = namer({ playerId, names })(g.about);

  const stances = Object.fromEntries(there.map((npcId) => [npcId, stanceOf([...moodRows, ...beliefRows].filter((r) => r.npc_id === npcId))]));
  // A thing that nobody came to settles nothing.
  const judged = g.kind === 'thing' && there.length > 0 ? verdictOf(Object.values(stances)) : null;
  const verdict = judged ? judged.verdict : '';
  const news = there.length > 0 ? gatherNews(g, { who, verdict }) : null;
  const villager = g.kind === 'thing' && Object.hasOwn(names, g.about);
  const mine = accusedMemory(verdict);
  const stamp = Date.now();
  const done = await env.DB.batch([
    env.DB.prepare("UPDATE gatherings SET state = 'over', verdict = ?, present = ? WHERE session_id = ? AND id = ? AND state = 'called' RETURNING id")
      .bind(verdict, there.length, sessionId, id),
    ...there.map((npcId) => {
      const m = gatherMemory(g, { who, verdict, stance: stances[npcId] });
      return env.DB.prepare(
        `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
         VALUES (?, ?, 'game', ?, 'gathering', ?, ?, ?, ?, ?)`,
      ).bind(sessionId, npcId, g.about, m.mood, m.importance, m.note, gameDay, stamp);
    }),
    ...(news ? [env.DB.prepare(
      `INSERT INTO happenings (session_id, kind, title, text, place, weight, far, game_day, created_at) VALUES (?, ?, ?, ?, '', ?, 0, ?, ?)`,
    ).bind(sessionId, news.kind, news.title.slice(0, NEWS_LIMITS.title), news.text.slice(0, NEWS_LIMITS.text), news.weight, gameDay, stamp)] : []),
    // A villager who was judged (for a killing: feuds.js) keeps the verdict, whether they stood there or not.
    ...(villager && judged ? [env.DB.prepare(
      `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
       SELECT ?, ?, 'game', ?, 'gathering', ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM npcs WHERE session_id = ? AND npc_id = ?)
         AND NOT EXISTS (SELECT 1 FROM gone WHERE session_id = ? AND npc_id = ?)`,
    ).bind(sessionId, g.about, g.about, mine.mood, mine.importance, mine.note, gameDay, stamp, sessionId, g.about, sessionId, g.about)] : []),
    // Amends are paid, or no guilt was found: the law has spoken, and the kin's killing rage cools into grief. (An outlaw is still hated.)
    ...(villager && judged && judged.verdict !== 'outlawed' ? [env.DB.prepare(
      `UPDATE memories SET mood = 'sad' WHERE session_id = ? AND about = ? AND source = 'game' AND event_type = 'done_to_me' AND mood = 'angry' AND importance >= ?`,
    ).bind(sessionId, g.about, HATE.one)] : []),
  ]);
  if (done[0].results.length === 0) return json({ ok: true, kind: g.kind, verdict: null, again: true });
  return json({
    ok: true, kind: g.kind, about: g.about, present: there.length,
    verdict: judged ? judged.verdict : null, against: judged ? judged.against : 0, for: judged ? judged.for : 0,
  });
}

// A gathering that was called and never held is let go.
export const dropGathering = (env, sessionId, id) =>
  env.DB.prepare("UPDATE gatherings SET state = 'over' WHERE session_id = ? AND id = ? AND state = 'called'").bind(sessionId, id).run();
export const GATHER_OPEN_DAYS = GATHER.open;

// The villagers' own lives: thinking, passing on gossip, praying, and gods who
// answer. The rules are in minds.js; this file reads and writes the database.
//
//   /npc/think     one villager thinks and gets the next few things to do
//   /npc/told      the game says that a piece of gossip was really spoken
//   /god/prayers   prayers that wait for an answer
//   /god/answer    a god answered one
//   /npc/errand    the game says how something agreed in a talk ended
//
// The game decides who may act as a god. These routes trust the game secret.

import { pickMemories, namer, madeOf, isGod, isGuest } from './lib.js';
import {
  json, badRequest, logSecurity, loadNpc, toMemory, limitsFrom,
  takeAllowance, askCharacter, spendThisMonth, keptStatement, WHILE_HERE,
} from './common.js';
import {
  ANSWERS, MIND_LIMITS,
  validateThinkRequest, validateToldRequest, validateAnswerRequest,
  buildThinkContent, sanitizeThought, mayPray, gossipWeight,
  answerNote, silenceNote, asksForSomething, clampFaith, budgetPace, playerPace, nextThinkIn, cutAtWord, guestIn,
} from './minds.js';
import { deedMemory } from './deeds.js';
import { skyMemory, isPrayedTo } from './minds.js';
import { loreOf } from './lore.js';
import { voicesIn } from './voices.js';
import { masterOf } from './own.js';
import { whimOf, moodOf } from './whims.js';
import { ERRAND, errandLines, errandMemory, readKept, validateErrandReport, errandRegard, movedRegard, regardUpsert } from './errands.js';
import { standingOf, reputeLines, villageView, viewKey } from './repute.js';
import { NIGHT_LIMITS, nightDue, aboutWhom, buildNightContent, sanitizeNight, pickBeliefs, toBelief } from './nights.js';
import {
  worldStatements, toNews, toStory, placesStatement, readPlaces, otherPeople, peopleStatement, goneStatement,
  gatheringStatements, dropGathering, GATHER_OPEN_DAYS,
} from './world-routes.js';
import { readCase, caseThought, accusationLines } from './case.js';
import { accusationsFor } from './case-routes.js';
import { gatheringDue, gatherLines, toGathering, VERDICTS, GATHER } from './gatherings.js';
import { feudOf, feudLines, markDeadly, killingToJudge, accusedLines, toDead, NO_FEUD } from './feuds.js';
import { BOOK, keeperOf, partOf, pageDue, pickEvents, buildPageContent, sanitizePage } from './book.js';
import { worldLines, shakenByNews, villageLines, PLACES_KEPT } from './news.js';

const MEMORIES_IN_A_THOUGHT = 6;
// So many things seen in one day are kept for good, the heaviest first come. What is done to oneself always is.
const DEEDS_KEPT_A_DAY = 6;
const PRAYERS_IN_A_THOUGHT = 2;
const TOLD_IN_A_THOUGHT = 4;

// Every change below hangs on a condition that is checked inside the same
// database statement, so two requests at the same moment can never both win:
// a prayer is answered once, and a rumour is heard once.
const PRAYER_OPEN = 'WHERE EXISTS (SELECT 1 FROM prayers WHERE id = ? AND answer IS NULL)';
const ECHO_DAYS = 3; // a thought so long after the answer is no longer about it
const ANSWERED_SHOWN = 12;
const ERRAND_OPEN = "WHERE EXISTS (SELECT 1 FROM errands WHERE id = ? AND state = 'open')";
const NOT_YET_TOLD = 'WHERE EXISTS (SELECT 1 FROM tellings WHERE id = ? AND told_on IS NULL)';

// Adds or takes trust, if the prayer is still open. A villager without a row
// starts like most people.
function changeFaith(env, sessionId, npcId, prayer, by, floor = 0) {
  const start = clampFaith(MIND_LIMITS.faithStart + by);
  return env.DB.prepare(
    `INSERT INTO faith (session_id, npc_id, god, level) SELECT ?, ?, ?, ? ${PRAYER_OPEN}
     ON CONFLICT(session_id, npc_id, god) DO UPDATE SET level = MAX(MIN(level, ?), MIN(?, level + ?))`,
  ).bind(sessionId, npcId, prayer.god, start, prayer.id, floor, MIND_LIMITS.faithMax, by);
}

// Writes a memory if the condition holds.
function remember(env, sessionId, npcId, { source, about, eventType, mood, importance, note, gameDay }, condition, id) {
  return env.DB.prepare(
    `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${condition}`,
  ).bind(sessionId, npcId, source, about, eventType, mood, importance, note, gameDay, Date.now(), id);
}

// How a villager's prayers to one god have fared is counted as it happens (prayer_counts), so that the god's list
// does not count every prayer of the world. what: 'prayed' | 'heard' | 'unheard'. A pair with no row yet has prayed once.
function countPrayer(env, sessionId, npcId, god, what, condition, id) {
  return env.DB.prepare(
    `INSERT INTO prayer_counts (session_id, npc_id, god, prayed, heard, unheard) SELECT ?, ?, ?, 1, ?, ? ${condition}
     ON CONFLICT(session_id, npc_id, god) DO UPDATE SET ${what} = ${what} + 1`,
  ).bind(sessionId, npcId, god, what === 'heard' ? 1 : 0, what === 'unheard' ? 1 : 0, id);
}

const slower = (reason, seconds) => json({ error: 'rate_limited', reason, nextThinkIn: seconds }, 429);
const sessionOver = () => json({ error: 'session_over' }, 409);

// ---------------------------------------------------------------------------
// POST /npc/think
// ---------------------------------------------------------------------------

export async function handleThink(env, body, path, ctx) {
  const checked = validateThinkRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, npcId } = checked.value;
  let { scene } = checked.value;
  // (the night walker's case: case.js)
  const theCase = readCase(body.scene);
  if (theCase === null) return badRequest(env, path, 'bad scene', body);

  const npc = await loadNpc(env, sessionId, npcId);
  if (!npc) return json({ error: 'npc_not_found' }, 404);
  if (npc.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', `think ${npcId}`, sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }
  if (npc.ended_at !== null) return sessionOver();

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
  const mine = await takeAllowance(env, `tp:${playerId}`, { daily: limits.thinkPerPlayerDaily });
  if (!mine) return slower('player_daily', 3600);
  if (!(await takeAllowance(env, 'think_global', { daily: limits.thinkGlobalDaily }))) return slower('global_daily', 3600);
  const pace = Math.max(budget.pace, playerPace(mine));
  // The one from outside who is here: the newcomer, or a god or an old man from the road in their place.
  const visitor = guestIn(scene) || playerId;

  const [memoryRows, mind, faithRows, prayerRows, npcRows, toldRows, spoke, newsRows, storyRows, placeRows, goneRows, beliefRows, nightRows, viewRows, gatherRows, buriedRows, errandRows] = (await env.DB.batch([
    env.DB.prepare(
      `SELECT id, source, about, event_type, mood, importance, note, game_day FROM memories
       WHERE session_id = ? AND npc_id = ? ORDER BY importance DESC, id DESC LIMIT 200`,
    ).bind(sessionId, npcId),
    env.DB.prepare('SELECT mood, thought FROM minds WHERE session_id = ? AND npc_id = ? AND updated_at > ?')
      .bind(sessionId, npcId, Date.now() - MIND_LIMITS.freshMs),
    env.DB.prepare('SELECT god, level FROM faith WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare(
      'SELECT id, god, kind, game_day, answer FROM prayers WHERE session_id = ? AND npc_id = ? ORDER BY id DESC LIMIT 10',
    ).bind(sessionId, npcId),
    peopleStatement(env, sessionId),
    env.DB.prepare(
      `SELECT listener, say, reply FROM tellings
       WHERE session_id = ? AND speaker = ? AND told_on IS NOT NULL ORDER BY id DESC LIMIT ?`,
    ).bind(sessionId, npcId, TOLD_IN_A_THOUGHT),
    // When did this one last speak with the one who is here: words of their own that were said, or a talk that is over.
    env.DB.prepare(
      `SELECT MAX(
         COALESCE((SELECT MAX(created_at) FROM tellings WHERE session_id = ? AND speaker = ? AND listener = ? AND told_on IS NOT NULL), 0),
         COALESCE((SELECT MAX(created_at) FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'chat' AND about = ?), 0)
       ) AS at`,
    ).bind(sessionId, npcId, visitor, sessionId, npcId, visitor),
    ...worldStatements(env, sessionId),
    placesStatement(env, sessionId),
    goneStatement(env, sessionId),
    env.DB.prepare('SELECT about, belief, mood, game_day FROM beliefs WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare('SELECT game_day, memory_id FROM nights WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    keptStatement(env, sessionId, viewKey(visitor)),
    ...gatheringStatements(env, sessionId),
    // (what this one said in a talk that they would do, and is still about: errands.js)
    env.DB.prepare(
      "SELECT id, asker, steps FROM errands WHERE session_id = ? AND npc_id = ? AND state = 'open' AND created_at > ? ORDER BY id DESC LIMIT 1",
    ).bind(sessionId, npcId, Date.now() - ERRAND.freshMs),
  ])).map((r) => r.results);

  // Asking the AI to hold back is not enough: everybody walks over, again and again. So this is a rule.
  const spokeLately = Date.now() - spoke[0].at < MIND_LIMITS.againMs;
  if (scene.people.includes(visitor) && spokeLately) {
    scene = { ...scene, people: scene.people.filter((id) => id !== visitor), sees: [...scene.sees, visitor] };
  }

  await closeOldPrayers(env, sessionId, npcId, prayerRows, scene.gameDay);

  const news = newsRows.map(toNews);
  const allMemories = memoryRows.map(toMemory);
  const names = Object.fromEntries(npcRows.map((r) => [r.npc_id, r.name]));
  const people = npcRows.filter((r) => scene.people.includes(r.npc_id)).map((r) => {
    const core = JSON.parse(r.core);
    return { id: r.npc_id, name: r.name, job: core.job, temper: core.personality };
  });
  // How the one from outside stands with the village as a whole (repute.js).
  const view = await villageView(env, sessionId, visitor, scene.gameDay, viewRows[0]);
  const standing = standingOf(view.memoryRows, view.beliefRows);
  // Is the village coming together, or is there cause for it? One gathering at a time (gatherings.js).
  const past = gatherRows.map(toGathering);
  let gathering = past.find((g) => g.state === 'called') || null;
  if (gathering && scene.gameDay - gathering.gameDay > GATHER_OPEN_DAYS) {
    await dropGathering(env, sessionId, gathering.id);
    gathering.state = 'over';
    gathering = null;
  }
  // Only for a game that holds them (scene.gatherings): another game is told of none and none is called.
  if (!scene.gatherings) gathering = null;
  // Murder among the villagers (feuds.js), only for a game whose villagers can kill and stand before the thing (scene.feuds).
  const feudNow = Date.now();
  const dead = goneRows.map(toDead);
  const living = npcRows.map((r) => r.npc_id).filter((id) => !dead.some((d) => d.npcId === id));
  const toJudge = scene.feuds ? killingToJudge({ dead, past, living, now: feudNow }) : null;
  if (!gathering && scene.gatherings) {
    const due = gatheringDue({
      standing, visitor, today: scene.gameDay, past, lastWrong: view.wrong, killer: toJudge ? toJudge.killer : null,
      gone: buriedRows.map((r) => ({ npcId: r.npc_id, gameDay: r.game_day })),
    });
    if (due) {
      const made = await env.DB.prepare(
        `INSERT INTO gatherings (session_id, kind, about, game_day, state, created_at) SELECT ?, ?, ?, ?, 'called', ?
         WHERE NOT EXISTS (SELECT 1 FROM gatherings WHERE session_id = ? AND state = 'called') RETURNING id`,
      ).bind(sessionId, due.kind, due.about, scene.gameDay, Date.now(), sessionId).first();
      if (made) gathering = { id: made.id, ...due, gameDay: scene.gameDay, state: 'called', verdict: '' };
    }
  }
  const lastThing = past.find((g) => g.kind === 'thing' && g.state === 'over' && VERDICTS.includes(g.verdict)) || null;
  // Whom this one hates enough to kill, from their own memories. Nobody strikes anybody at a gathering.
  const feud = scene.feuds && !scene.gathering
    ? feudOf({ rows: memoryRows, self: npcId, dead, past: gathering && !past.includes(gathering) ? [gathering, ...past] : past, living, now: feudNow })
    : NO_FEUD;
  const nameOf = namer({ playerId, names });
  // (one the player accused of being the night walker: its own words. Asked for only when a thing over a villager is in question)
  const accusations = [lastThing, gathering].some((g) => g && g.kind === 'thing' && Object.hasOwn(names, g.about)) ? await accusationsFor(env, sessionId) : [];
  // Otherwise a villager stands before the thing only for a killing: the words for it, and the lines for the one who is judged.
  const thingLines = (g, there) => {
    if (!g) return [];
    if (g.kind !== 'thing' || !Object.hasOwn(names, g.about)) return gatherLines(g, { who: nameOf(g.about), there, today: scene.gameDay });
    const accusation = accusations.find((a) => a.id === g.id);
    if (accusation) return accusationLines(accusation, g, { npcId, nameOf, there, today: scene.gameDay });
    const victim = toJudge && toJudge.killer === g.about ? nameOf(toJudge.victim) : '';
    if (g.about === npcId) return accusedLines(g, { there, victim, verdictFresh: scene.gameDay - g.gameDay <= GATHER.told });
    return gatherLines(g, { who: nameOf(g.about), there, today: scene.gameDay, why: victim ? `for the killing of ${victim}` : 'for a killing' });
  };
  // (how far they believe in the sky god, from the game: it counts in a sky world and nowhere else)
  const skyFaith = loreOf(sessionId) === 'sky' ? scene.skyFaith : null;
  const canPray = mayPray({
    lastPrayerDay: prayerRows.length ? prayerRows[0].game_day : null, gameDay: scene.gameDay, sights: scene.sights,
    shaken: shakenByNews(news, scene.gameDay),
  });

  const input = await askCharacter(env, {
    npc,
    world: sessionId,
    messages: [{
      role: 'user',
      content: buildThinkContent({
        scene,
        playerId,
        people,
        names,
        memories: pickMemories(allMemories, { aboutId: visitor, today: scene.gameDay, limit: MEMORIES_IN_A_THOUGHT, nearIds: [...scene.people, ...(scene.sees || [])] }),
        made: madeOf(JSON.parse(npc.core)),
        beliefs: pickBeliefs(beliefRows.map(toBelief), { nearIds: [...scene.people, ...(scene.sees || []), visitor], limit: NIGHT_LIMITS.inAThought }),
        told: toldRows.reverse(),
        mind: mind[0] || null,
        faith: Object.fromEntries(faithRows.map((r) => [r.god, r.level])),
        prayers: prayerRows
          .filter((p) => p.answer === null && !waitedTooLong(p, scene.gameDay))
          .slice(0, PRAYERS_IN_A_THOUGHT)
          .map((p) => ({ god: p.god, kind: p.kind, gameDay: p.game_day })),
        canPray,
        skyFaith,
        spokeLately,
        whim: whimOf({
          npcId, day: scene.gameDay, lord: masterOf(scene.own),
          others: otherPeople(npcRows, npcId, goneRows, scene.gameDay).filter((p) => !p.gone).map((p) => p.name),
        }),
        mood: moodOf({ npcId, day: scene.gameDay, hour: scene.hour, somebody: people.length > 0 }),
        // (what a god said inside their head or in a dream, for the sight "heard_voice": read from the memories in hand)
        voices: scene.sights.some((x) => x.what === 'heard_voice') ? voicesIn(memoryRows) : {},
        world: [
          // (the places are in the scene already: here only who is who)
          ...villageLines({ people: otherPeople(npcRows, npcId, goneRows, scene.gameDay) }),
          ...worldLines({ news, story: storyRows.map(toStory), today: scene.gameDay, npcId }),
          ...reputeLines(standing, {
            who: namer({ playerId, names })(visitor), id: visitor, crowd: people.length, acts: scene.acts === true,
            here: scene.people.includes(visitor) || (scene.sees || []).includes(visitor),
            outlawed: Boolean(lastThing && lastThing.about === visitor && lastThing.verdict === 'outlawed'),
          }),
          ...thingLines(lastThing, false),
          ...thingLines(gathering, scene.gathering),
          ...caseThought(theCase),
          ...feudLines(feud, { here: [...scene.people, ...(scene.sees || [])], nameOf, past }),
          ...errandLines(errandRows[0] ? { asker: errandRows[0].asker, steps: readKept(errandRows[0].steps) } : null, namer({ playerId, names })),
        ],
      }),
    }],
    tool: 'npc_think',
    purpose: 'think',
  });

  const thought = sanitizeThought(input, {
    scene, playerId, listeners: people.map((p) => p.id), known: npcRows.map((r) => r.npc_id), canPray, skyFaith,
    names: npcRows.map((r) => r.name),
  });
  if (!thought) return json({ error: 'ai_unavailable', nextThinkIn: nextThinkIn(false, pace) }, 502);

  const stamp = Date.now();
  const writes = [
    env.DB.prepare(
      `INSERT INTO minds (session_id, npc_id, mood, thought, game_day, updated_at) SELECT ?, ?, ?, ?, ?, ? ${WHILE_HERE}
       ON CONFLICT(session_id, npc_id) DO UPDATE SET
         mood = excluded.mood, thought = excluded.thought, game_day = excluded.game_day, updated_at = excluded.updated_at
       RETURNING npc_id`,
    ).bind(sessionId, npcId, thought.mood, thought.thought, scene.gameDay, stamp, sessionId),
    // A new plan replaces the old one, so gossip that was never spoken is gone.
    env.DB.prepare('DELETE FROM tellings WHERE session_id = ? AND speaker = ? AND told_on IS NULL').bind(sessionId, npcId),
    env.DB.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?').bind(stamp, sessionId),
  ];
  // The world's named places, kept for the talks. Written only when they have changed.
  const placeList = JSON.stringify(scene.places.filter((id) => id !== 'home').slice(0, PLACES_KEPT));
  const placesChanged = placeList !== JSON.stringify(readPlaces(placeRows));


  // (what one of a god's court comes to them to say is a thing told, too: they do not come with it twice)
  const spoken = thought.steps.filter((s) => s.do === 'talk_to' || s.do === 'seek_lord');
  for (const step of spoken) {
    writes.push(env.DB.prepare(
      `INSERT INTO tellings (session_id, speaker, listener, about, note, say, reply, importance, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? ${WHILE_HERE} RETURNING id`,
    ).bind(
      sessionId, npcId, step.with, step.about || npcId, cutAtWord(`${npc.name} told me: ${step.say}`, 200),
      step.say, step.reply, gossipWeight(step.about, allMemories), stamp, sessionId,
    ));
  }
  if (thought.prayer) {
    const { god, kind, words } = thought.prayer;
    writes.push(env.DB.prepare(
      `INSERT INTO prayers (session_id, npc_id, god, kind, words, game_day, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ? ${WHILE_HERE} RETURNING id`,
    ).bind(sessionId, npcId, god, kind, words, scene.gameDay, stamp, sessionId));
  }

  const firstExtra = writes.length;
  if (thought.prayer) writes.push(countPrayer(env, sessionId, npcId, thought.prayer.god, 'prayed', WHILE_HERE, sessionId));
  if (placesChanged) {
    writes.push(env.DB.prepare(
      `INSERT INTO places (session_id, list, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET list = excluded.list, updated_at = excluded.updated_at`,
    ).bind(sessionId, placeList, stamp));
  }
  // What was done in front of them stays with them. The game may tell the same thing twice
  // (a thought that failed is asked again): the same words on the same day are one memory.
  for (const sight of scene.sights) {
    const m = sight.what === 'saw_deed' || sight.what === 'was_done' ? deedMemory(sight, nameOf) : skyMemory(sight, nameOf);
    if (!m) continue;
    writes.push(env.DB.prepare(
      `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
       SELECT ?, ?, 'game', ?, ?, ?, ?, ?, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'game' AND game_day = ? AND note = ?)
         AND (? = 'done_to_me' OR (SELECT COUNT(*) FROM memories
              WHERE session_id = ? AND npc_id = ? AND source = 'game' AND game_day = ? AND event_type = 'saw_deed') < ?)`,
    ).bind(
      sessionId, npcId, m.about, m.eventType, m.mood, m.importance, m.note, scene.gameDay, stamp,
      sessionId, npcId, scene.gameDay, m.note, m.eventType, sessionId, npcId, scene.gameDay, DEEDS_KEPT_A_DAY,
    ));
  }
  // The first thought after a god answered them is kept beside that prayer, for the god to read (/god/prayers).
  writes.push(env.DB.prepare(
    `INSERT OR IGNORE INTO prayer_echoes (prayer_id, session_id, mood, thought, created_at)
     SELECT p.id, p.session_id, ?, ?, ? FROM prayers p
     WHERE p.session_id = ? AND p.npc_id = ? AND p.answer IS NOT NULL AND p.answer != 'silence' AND p.game_day >= ?
     ORDER BY p.id DESC LIMIT 1`,
  ).bind(thought.mood, thought.thought, stamp, sessionId, npcId, scene.gameDay - ECHO_DAYS));
  const done = (await env.DB.batch(writes)).map((r) => r.results);
  if (done[0].length === 0) return sessionOver(); // the player left while Claude was thinking
  const ids = done.slice(3, firstExtra).map((r) => r[0].id);
  spoken.forEach((step, i) => { step.tellId = ids[i]; });

  // The first thought of a new day: the night's work, after the answer has gone out. Not when money is short.
  if (budget.pace === 1) {
    const night = sleepOn(env, {
      npc, sessionId, npcId, playerId, today: scene.gameDay, memories: allMemories, beliefs: beliefRows.map(toBelief),
      night: nightRows[0] ? { gameDay: nightRows[0].game_day, memoryId: nightRows[0].memory_id } : null,
      names, known: npcRows.map((r) => r.npc_id),
    }).catch((error) => console.error('night failed', error && error.message));
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(night);
    else await night;
  }

  // A keeper of the village's memory writes a page on a morning with something to tell (book.js). Not when money is short.
  const keeper = keeperOf(JSON.parse(npc.core));
  if (keeper && budget.pace === 1) {
    const nameOf = namer({ playerId, names });
    const page = writePage(env, {
      npc, keeper, sessionId, npcId, today: scene.gameDay, nameOf,
      view: standing ? { who: nameOf(visitor), word: standing.word } : null,
    }).catch((error) => console.error('page failed', error && error.message));
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(page);
    else await page;
  }

  return json({
    mood: thought.mood,
    thought: thought.thought,
    steps: markDeadly(thought.steps, feud),
    prayer: thought.prayer ? { id: ids.at(-1), ...thought.prayer } : null,
    hail: thought.hail,
    gasp: thought.gasp,
    // (how the one from outside stands in the village just now: a word for the game to show, or null)
    standing: standing ? standing.word : null,
    // (a gathering the village is called to: the game brings them together and tells /world/gathering who came)
    gathering: gathering ? { id: gathering.id, kind: gathering.kind, about: gathering.about } : null,
    ifIBump: thought.ifIBump,
    ifBumped: thought.ifBumped,
    nextThinkIn: nextThinkIn(scene.near, pace),
  });
}

// Once a game day a villager turns the day over and settles what they now hold true about the people in it (nights.js).
async function sleepOn(env, { npc, sessionId, npcId, playerId, today, memories, beliefs, night, names, known }) {
  const fresh = memories.filter((m) => m.id > (night ? night.memoryId : 0));
  const due = nightDue({ today, night, fresh });
  if (due === 'no') return;
  const turned = fresh.filter((m) => m.gameDay < today).sort((a, b) => b.importance - a.importance || b.id - a.id).slice(0, NIGHT_LIMITS.memoriesIn);
  const mark = due === 'settle' ? Math.max(...turned.map((m) => m.id)) : (night ? night.memoryId : 0);
  // The mark first, and only one thought can move it: two thoughts in the same morning do not both pay for the night.
  const claimed = await env.DB.prepare(
    `INSERT INTO nights (session_id, npc_id, game_day, memory_id, updated_at) SELECT ?, ?, ?, ?, ? ${WHILE_HERE}
     ON CONFLICT(session_id, npc_id) DO UPDATE SET game_day = excluded.game_day, memory_id = excluded.memory_id, updated_at = excluded.updated_at
       WHERE nights.game_day < excluded.game_day
     RETURNING npc_id`,
  ).bind(sessionId, npcId, today, mark, Date.now(), sessionId).all();
  if (claimed.results.length === 0) return;
  // The night also lets go of the small things a villager saw, once they are two hours old in the real world: all of them
  // up to the night's mark, which the night has had before it (it turns over the twenty heaviest of a day, so on a
  // crowded day the smallest are let go unturned). What a quiet day left waits for a night that settles. It is done
  // last, when what the night settled is written: if the night fails, nothing is forgotten until the next one.
  const forget = () => env.DB.prepare(
    "DELETE FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'game' AND importance <= ? AND created_at < ? AND id <= ?",
  ).bind(sessionId, npcId, NIGHT_LIMITS.small, Date.now() - NIGHT_LIMITS.smallKeptMs, mark).run()
    .catch((error) => console.error('forgetting failed', error && error.message));
  if (due !== 'settle') { await forget(); return; }

  const whom = aboutWhom({ memories: turned, beliefs, known, playerId });
  const input = await askCharacter(env, {
    npc,
    world: sessionId,
    messages: [{ role: 'user', content: buildNightContent({ today, memories: turned.sort((a, b) => a.id - b.id), beliefs, whom, playerId, names }) }],
    tool: 'npc_night',
    purpose: 'night',
  });
  const settled = sanitizeNight(input, { allowed: whom, playerId });
  if (!input) return;   // the night failed: nothing is forgotten
  if (!settled || settled.length === 0) { await forget(); return; }
  const stamp = Date.now();
  await env.DB.batch([
    ...settled.map((b) => env.DB.prepare(
      `INSERT INTO beliefs (session_id, npc_id, about, belief, mood, game_day, updated_at) SELECT ?, ?, ?, ?, ?, ?, ? ${WHILE_HERE}
       ON CONFLICT(session_id, npc_id, about) DO UPDATE SET
         belief = excluded.belief, mood = excluded.mood, game_day = excluded.game_day, updated_at = excluded.updated_at`,
    ).bind(sessionId, npcId, b.about, b.belief, b.mood, today, stamp, sessionId)),
    // Only so many are held. The ones longest left alone go.
    env.DB.prepare(
      `DELETE FROM beliefs WHERE session_id = ? AND npc_id = ? AND about NOT IN
         (SELECT about FROM beliefs WHERE session_id = ? AND npc_id = ? ORDER BY game_day DESC, updated_at DESC LIMIT ?)`,
    ).bind(sessionId, npcId, sessionId, npcId, NIGHT_LIMITS.kept),
  ]);
  await forget();
}

// A keeper writes one page of the world's book: from the game's own happenings and what they saw themselves, nothing else (book.js).
async function writePage(env, { npc, keeper, sessionId, npcId, today, nameOf, view }) {
  const mine = (await env.DB.prepare(
    "SELECT title, game_day, upto, story_upto FROM pages WHERE session_id = ? AND npc_id = ? AND text != '' ORDER BY id DESC LIMIT ?",
  ).bind(sessionId, npcId, BOOK.earlier).all()).results;
  const last = mine[0] ? { gameDay: mine[0].game_day, upto: mine[0].upto, storyUpto: mine[0].story_upto } : null;
  if (last && today <= last.gameDay) return;
  const [eventRows, storyRows, memoryRows] = (await env.DB.batch([
    env.DB.prepare('SELECT id, text, place, weight, far, game_day FROM happenings WHERE session_id = ? AND id > ? ORDER BY id DESC LIMIT 60').bind(sessionId, last ? last.upto : 0),
    env.DB.prepare('SELECT id, title, knows, game_day FROM story WHERE session_id = ? AND id > ? ORDER BY id LIMIT 8').bind(sessionId, last ? last.storyUpto : 0),
    env.DB.prepare(
      `SELECT about, mood, note, game_day FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'game'
       AND event_type IN ('saw_deed', 'done_to_me', 'gathering') AND game_day >= ? ORDER BY importance DESC, id DESC LIMIT ?`,
    // (a first page reaches back over all they have seen)
    ).bind(sessionId, npcId, last ? last.gameDay : 0, BOOK.memoriesIn),
  ])).map((r) => r.results);
  const events = eventRows.map((r) => ({ id: r.id, text: r.text, place: r.place, weight: r.weight, far: r.far === 1, gameDay: r.game_day }));
  const story = storyRows.map((r) => ({ id: r.id, title: r.title, knows: r.knows, gameDay: r.game_day }));
  if (!pageDue({ today, last, events, story })) return;

  // The page is begun first, empty, and only one thought can begin it: two thoughts in the same morning do not both pay for it.
  const upto = Math.max(last ? last.upto : 0, ...events.map((e) => e.id));
  const storyUpto = Math.max(last ? last.storyUpto : 0, ...story.map((s) => s.id));
  const begun = await env.DB.prepare(
    `INSERT INTO pages (session_id, npc_id, keeper, part, title, text, game_day, upto, story_upto, created_at)
     SELECT ?, ?, ?, ?, '', '', ?, ?, ?, ? ${WHILE_HERE} ON CONFLICT(session_id, npc_id, game_day) DO NOTHING RETURNING id`,
  ).bind(sessionId, npcId, keeper, partOf(keeper), today, upto, storyUpto, Date.now(), sessionId).all();
  if (begun.results.length === 0) return;
  const id = begun.results[0].id;

  const input = await askCharacter(env, {
    npc,
    world: sessionId,
    messages: [{
      role: 'user',
      content: buildPageContent({
        keeper, today, events: pickEvents(events), story, view, nameOf, earlier: mine.map((p) => p.title),
        memories: memoryRows.map((m) => ({ about: m.about, mood: m.mood || 'calm', note: m.note, gameDay: m.game_day })),
      }),
    }],
    tool: 'npc_page',
    purpose: 'book',
  });
  const page = sanitizePage(input);
  // (nothing usable came back: the page is torn out, and tomorrow's is written from the same days)
  if (!page) return env.DB.prepare("DELETE FROM pages WHERE id = ? AND text = ''").bind(id).run();
  return env.DB.prepare('UPDATE pages SET title = ?, text = ? WHERE id = ?').bind(page.title, page.text, id).run();
}

// A god gets at least one whole day and night to answer. A prayer from a day
// that has not come yet belongs to an earlier world: the player began again.
const waitedTooLong = (prayer, today) => today - prayer.game_day >= 2 || prayer.game_day > today;

// Prayers nobody answered become a memory of silence, and trust cools a little.
async function closeOldPrayers(env, sessionId, npcId, prayers, today) {
  const statements = [];
  for (const p of prayers) {
    if (p.answer !== null || !waitedTooLong(p, today)) continue;
    // Thanks ask for nothing, so nobody is hurt when nothing comes.
    if (p.game_day < today && asksForSomething(p.kind)) {
      statements.push(
        changeFaith(env, sessionId, npcId, p, -1, MIND_LIMITS.silenceFloor),
        remember(env, sessionId, npcId, {
          source: 'game', about: p.god, eventType: 'prayer_unanswered', mood: 'sad', importance: 4,
          note: silenceNote(p), gameDay: today,
        }, PRAYER_OPEN, p.id),
      );
    }
    statements.push(
      countPrayer(env, sessionId, npcId, p.god, 'unheard', PRAYER_OPEN, p.id),
      env.DB.prepare("UPDATE prayers SET answer = 'silence' WHERE id = ? AND answer IS NULL").bind(p.id),
    );
  }
  if (statements.length > 0) await env.DB.batch(statements);
}

// ---------------------------------------------------------------------------
// POST /npc/told   The words were spoken next to the listener. Now they know.
// ---------------------------------------------------------------------------

export async function handleTold(env, body, path) {
  const checked = validateToldRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, tellId, gameDay, caught } = checked.value;
  if (!(await ownsSession(env, sessionId, playerId, 'told'))) return json({ error: 'forbidden' }, 403);

  const telling = await env.DB.prepare(
    'SELECT speaker, listener, about, note, importance FROM tellings WHERE id = ? AND session_id = ? AND told_on IS NULL',
  ).bind(tellId, sessionId).first();
  if (!telling) return json({ heard: false });

  const { speaker, listener } = telling;
  if (listener === playerId || isGuest(listener)) {
    // Said to the player (or the god whose shape they wear), who remembers without help. The villager remembers having said it.
    const mark = await env.DB.prepare('UPDATE tellings SET told_on = ? WHERE id = ? AND told_on IS NULL').bind(gameDay, tellId).run();
    return json({ heard: mark.meta.changes > 0 });
  }
  const results = await env.DB.batch([
    // The same words on the same day do not make a second memory.
    env.DB.prepare(
      `DELETE FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'gossip' AND note = ? AND game_day = ?
         AND ${NOT_YET_TOLD.replace('WHERE ', '')}`,
    ).bind(sessionId, listener, telling.note, gameDay, tellId),
    remember(env, sessionId, listener, {
      source: 'gossip', about: telling.about, eventType: 'heard_from', mood: 'curious',
      importance: telling.importance, note: telling.note, gameDay,
    }, NOT_YET_TOLD, tellId),
    // Small talk is forgotten before real news. (The plus keeps the database to this one's rumours: without it, it walks
    // through everything they remember in order of weight.)
    env.DB.prepare(
      `DELETE FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'gossip' AND id NOT IN
         (SELECT id FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'gossip' ORDER BY +importance DESC, id DESC LIMIT ?)`,
    ).bind(sessionId, listener, sessionId, listener, MIND_LIMITS.gossipKept),
    env.DB.prepare(
      `DELETE FROM tellings WHERE session_id = ? AND speaker = ? AND told_on IS NOT NULL AND id NOT IN
         (SELECT id FROM tellings WHERE session_id = ? AND speaker = ? AND told_on IS NOT NULL ORDER BY id DESC LIMIT ?)`,
    ).bind(sessionId, speaker, sessionId, speaker, MIND_LIMITS.toldKept),
    ...(await caughtMemories(env, { sessionId, playerId, tellId, gameDay, caught, telling })),
    env.DB.prepare('UPDATE tellings SET told_on = ? WHERE id = ? AND told_on IS NULL RETURNING id').bind(gameDay, tellId),
  ]);
  return json({ heard: results.at(-1).results.length > 0 });
}

// Somebody came upon two who whispered (evening.js): both keep that they may have been heard. A small thing, soon forgotten.
async function caughtMemories(env, { sessionId, playerId, tellId, gameDay, caught, telling }) {
  const { speaker, listener, about } = telling;
  if (!caught || caught === speaker || caught === listener) return [];
  const rows = await env.DB.prepare('SELECT npc_id, name FROM npcs WHERE session_id = ? AND npc_id IN (?, ?, ?, ?)').bind(sessionId, speaker, listener, about, caught).all();
  const nameOf = namer({ playerId, names: Object.fromEntries(rows.results.map((r) => [r.npc_id, r.name])) });
  return [[speaker, listener], [listener, speaker]].map(([one, other]) => remember(env, sessionId, one, {
    source: 'game', about: caught, eventType: 'saw_deed', mood: 'suspicious', importance: 3, gameDay,
    note: `${nameOf(other)} and I were talking low about ${caught === about ? 'them' : nameOf(about)}, and ${nameOf(caught)} came upon us. They may have heard it.`,
  }, NOT_YET_TOLD, tellId));
}

// ---------------------------------------------------------------------------
// POST /god/prayers   Prayers that still wait, newest first.
// ---------------------------------------------------------------------------

export async function handlePrayers(env, body, path) {
  const { sessionId, playerId } = body || {};
  const checked = validateToldRequest({ sessionId, playerId, tellId: 1, gameDay: 0 });
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  if (!(await ownsSession(env, sessionId, playerId, 'prayers'))) return json({ error: 'forbidden' }, 403);

  const [rows, answered, faithRows, moodRows, counts] = await Promise.all([
    env.DB.prepare(
      `SELECT p.id, p.npc_id, n.name, p.god, p.kind, p.words, p.game_day FROM prayers p
       JOIN npcs n ON n.session_id = p.session_id AND n.npc_id = p.npc_id
       WHERE p.session_id = ? AND p.answer IS NULL ORDER BY p.id DESC LIMIT 20`,
    ).bind(sessionId).all(),
    // what the god has answered lately, with the first thought the villager had after it
    env.DB.prepare(
      `SELECT p.id, p.npc_id, n.name, p.god, p.kind, p.words, p.game_day, p.answer, e.mood AS after_mood, e.thought AS after FROM prayers p
       JOIN npcs n ON n.session_id = p.session_id AND n.npc_id = p.npc_id
       LEFT JOIN prayer_echoes e ON e.prayer_id = p.id
       WHERE p.session_id = ? AND p.answer IS NOT NULL AND p.answer != 'silence' ORDER BY p.id DESC LIMIT ?`,
    ).bind(sessionId, ANSWERED_SHOWN).all(),
    env.DB.prepare('SELECT npc_id, god, level FROM faith WHERE session_id = ?').bind(sessionId).all(),
    env.DB.prepare('SELECT npc_id, mood FROM minds WHERE session_id = ?').bind(sessionId).all(),
    env.DB.prepare('SELECT npc_id, god, prayed, heard, unheard FROM prayer_counts WHERE session_id = ?').bind(sessionId).all(),
  ]);
  const faith = new Map(faithRows.results.map((r) => [`${r.npc_id}|${r.god}`, r.level]));
  const mood = new Map(moodRows.results.map((r) => [r.npc_id, r.mood]));
  const count = new Map(counts.results.map((r) => [`${r.npc_id}|${r.god}`, r]));
  const one = (r) => {
    const c = count.get(`${r.npc_id}|${r.god}`) || { prayed: 1, heard: 0, unheard: 0 };
    return {
      id: r.id, npcId: r.npc_id, name: r.name, god: r.god, kind: r.kind, words: r.words, gameDay: r.game_day,
      // how far they trust this god (0 to 10; 5 is like most people), their mood, and how their prayers to this god have fared
      faith: faith.get(`${r.npc_id}|${r.god}`) ?? MIND_LIMITS.faithStart, mood: mood.get(r.npc_id) || 'calm',
      prayed: c.prayed, heard: c.heard, unheard: c.unheard,
    };
  };
  return json({
    prayers: rows.results.map(one),
    answered: answered.results.map((r) => ({ ...one(r), answer: r.answer, after: r.after || '', afterMood: r.after_mood || '' })),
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
    'SELECT id, npc_id, god, kind FROM prayers WHERE id = ? AND session_id = ? AND answer IS NULL',
  ).bind(prayerId, sessionId).first();
  if (!prayer || !isPrayedTo(prayer.god)) return json({ answered: false });

  // All or nothing: trust, memory and the answer itself are one transaction.
  const how = ANSWERS[answer];
  const results = await env.DB.batch([
    changeFaith(env, sessionId, prayer.npc_id, prayer, how.faith),
    remember(env, sessionId, prayer.npc_id, {
      source: 'game', about: prayer.god, eventType: how.event, mood: how.mood, importance: 8,
      note: answerNote(answer, prayer), gameDay,
    }, PRAYER_OPEN, prayer.id),
    countPrayer(env, sessionId, prayer.npc_id, prayer.god, 'heard', PRAYER_OPEN, prayer.id),
    env.DB.prepare('UPDATE prayers SET answer = ? WHERE id = ? AND answer IS NULL RETURNING id').bind(answer, prayer.id),
  ]);
  if (results.at(-1).results.length === 0) return json({ answered: false });
  return json({ answered: true, npcId: prayer.npc_id });
}

// ---------------------------------------------------------------------------
// POST /npc/errand   What a villager said in a talk that they would do is done, or came to nothing, or the one
// they waited for never came. They remember it, in words of the backend's own.
// ---------------------------------------------------------------------------

export async function handleErrand(env, body, path) {
  const checked = validateErrandReport(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, errandId, state, gameDay } = checked.value;
  if (!(await ownsSession(env, sessionId, playerId, 'errand'))) return json({ error: 'forbidden' }, 403);

  const [row, nameRows] = await Promise.all([
    env.DB.prepare("SELECT id, npc_id, asker, steps FROM errands WHERE id = ? AND session_id = ? AND state = 'open'").bind(errandId, sessionId).first(),
    env.DB.prepare('SELECT npc_id, name FROM npcs WHERE session_id = ?').bind(sessionId).all(),
  ]);
  if (!row) return json({ recorded: false });
  const names = Object.fromEntries(nameRows.results.map((r) => [r.npc_id, r.name]));
  const m = errandMemory({ asker: row.asker, steps: readKept(row.steps) }, state, namer({ playerId, names }));
  // One statement decides it: reported twice, it is remembered once.
  const results = await env.DB.batch([
    ...(m ? [remember(env, sessionId, row.npc_id, { source: 'game', about: row.asker, eventType: m.eventType, mood: m.mood, importance: m.importance, note: m.note, gameDay }, ERRAND_OPEN, row.id)] : []),
    env.DB.prepare("UPDATE errands SET state = ? WHERE id = ? AND state = 'open' RETURNING id").bind(state, row.id),
  ]);
  const recorded = results.at(-1).results.length > 0;
  // A word kept or broken moves how far they trust the one it was given to (not a god: that is faith).
  const regard = recorded && !isGod(row.asker) ? errandRegard(readKept(row.steps), state) : null;
  if (regard) {
    const was = await env.DB.prepare('SELECT level, game_day, moved FROM regards WHERE session_id = ? AND npc_id = ? AND about = ?').bind(sessionId, row.npc_id, row.asker).first();
    const trust = movedRegard(was, regard, gameDay);
    if (trust.changed) await regardUpsert(env, sessionId, row.npc_id, row.asker, trust, gameDay, Date.now()).run();
  }
  return json({ recorded, npcId: row.npc_id });
}

// Only while the player is here: nobody can read or change a sleeping world.
async function ownsSession(env, sessionId, playerId, what) {
  const session = await env.DB.prepare('SELECT player_id, ended_at FROM sessions WHERE id = ?').bind(sessionId).first();
  if (session && session.player_id === playerId) return session.ended_at === null;
  await logSecurity(env, 'wrong_session', what, sessionId, playerId);
  return false;
}

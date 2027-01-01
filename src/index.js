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

import { loreOf, notOfThisWorld, answerForSky } from './lore.js';
import {
  LIMITS,
  safeEqual,
  validateId,
  validateRegisterRequest,
  validateMessageRequest,
  validateEventRequest,
  sanitizeReply,
  sanitizeMemory,
  pickMemories,
  buildUserContent,
  whoSpeaks,
  openingLine,
  namer,
  madeOf,
  isGod,
  presenceOf,
  isGuest,
} from './lib.js';
import {
  json, badRequest, logSecurity, securityInsert, loadNpc, toMemory, todayUtc, meteredDb, dbUseSample, dbUseKind, dbUseStatement,
  reserveCall, reserveGlobal, takeAllowance, limitsFrom, askCharacter, spendThisMonth, monthIsSpent, keptStatement, WHILE_HERE,
} from './common.js';
import { MIND_LIMITS, NEWCOMER, gossipWeight, cutAtWord } from './minds.js';
import { farLines, FARS } from './voices.js';
import { handleVoice } from './voice-routes.js';
import { readOwn, ownLines, masterOf } from './own.js';
import { whimOf, whimLines } from './whims.js';
import { readCase, caseLines, toldOf, TOLD_NONE } from './case.js';
import { handleAccuse, handleJudged, handleSentence } from './case-routes.js';
import { readPlanScene, planLines, sanitizeTalk, planWords, keptSteps, oldAction, movedRegard, regardLine, regardUpsert, boundLines } from './errands.js';
import { readDid, didLines, withDid, saidWithDid } from './deeds.js';
import { NIGHT_LIMITS, pickBeliefs, beliefLines, toBelief } from './nights.js';
import { keeperOf, pageLines } from './book.js';
import { standingOf, reputeLines, villageView, viewKey } from './repute.js';
import { handleThink, handleTold, handlePrayers, handleAnswer, handleErrand } from './mind-routes.js';
import { handleStoryErrand, handleStoryErrandJudged, handleStoryErrandEnded } from './story-routes.js';
import { handleVillageWork, handleVillageChild, handleVillageGrown, handleVillageState } from './village.js';
import { handleSessionForget, sessionFitsPlayer } from './saves.js';
import { handleDied, handleRaised } from './deaths.js';
import { handleEvening, handleEveningHeld, handleOverheard, handleStone, handleStones } from './evening-routes.js';
import {
  handleWorldEvent, handleStory, handleHistory, handleGone, worldStatements, toNews, toStory, placesStatement, readPlaces, otherPeople, peopleStatement,
  goneStatement,
  handleGathering, handleBook, handleTelling,
} from './world-routes.js';
import { worldLines, villageLines } from './news.js';

const MAX_BODY_CHARS = 8000;
const TURNS_SENT_TO_CLAUDE = 16;  // short-term memory: the last 8 exchanges (3 was too few: they forgot what was said a minute ago)
const TURNS_KEPT = 30;
const MEMORIES_SENT_TO_CLAUDE = 8;
const MEMORIES_CONSIDERED = 200;
const TOLD_SENT_TO_CLAUDE = 3;
const CHAT_KEPT_AT_MOST_MS = 24 * 3600 * 1000;

const SILENT = { say: '', action: 'none', target: null };

export default {
  async fetch(request, env, ctx) {
    try {
      // Every question to the database is counted (common.js), also what goes on after the answer has left
      // (a night's work, a page of the book), and one request in ten is written down for the owner's page.
      const tally = { read: 0, written: 0, queries: 0 };
      const after = [];
      const waits = ctx && typeof ctx.waitUntil === 'function';
      const later = waits ? { waitUntil: (work) => { after.push(work); ctx.waitUntil(work); } } : ctx;
      const response = await route(request, { ...env, DB: meteredDb(env.DB, tally) }, later);
      const every = dbUseSample(env);
      if (waits && every > 0 && Math.random() * every < 1) {
        const kind = dbUseKind(new URL(request.url).pathname);
        ctx.waitUntil(Promise.allSettled(after)
          .then(() => dbUseStatement(env.DB, kind, tally, every).run())
          .catch((error) => console.error('db use not written', error && error.message)));
      }
      if (env.D1_METER !== 'true') return response;
      // (the tests that keep a thought cheap read the tally of one request here)
      const headers = new Headers(response.headers);
      headers.set('x-d1-rows-read', String(tally.read));
      headers.set('x-d1-rows-written', String(tally.written));
      headers.set('x-d1-queries', String(tally.queries));
      return new Response(response.body, { status: response.status, headers });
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
  '/session/forget': handleSessionForget, // (saves.js: the player deleted that save)
  // The villagers' own lives (mind-routes.js)
  '/npc/think': handleThink,
  '/npc/told': handleTold,
  '/god/prayers': handlePrayers,
  '/god/answer': handleAnswer,
  '/npc/errand': handleErrand,
  // The world's own memory (world-routes.js)
  '/world/event': handleWorldEvent,
  '/world/story': handleStory,
  '/world/history': handleHistory,
  '/npc/gone': handleGone,
  '/npc/died': handleDied, // (deaths.js: one is dead: their own memories go, their kin remember)
  '/npc/raised': handleRaised, // (deaths.js: a god called back one whose death was still held)
  '/god/voice': handleVoice, // (voices.js: a god speaks inside one head or many, or in a dream)
  '/world/gathering': handleGathering,
  '/world/accuse': handleAccuse, // (case-routes.js: the player names one before the thing; the game judges)
  '/world/judged': handleJudged,
  '/world/sentence': handleSentence,
  '/world/book': handleBook,
  '/world/telling': handleTelling,
  '/world/evening': handleEvening, // (evening.js: the skald by the fire, what two whisper, the stones over the dead)
  '/world/evening/held': handleEveningHeld,
  '/world/overheard': handleOverheard,
  '/world/stone': handleStone,
  '/world/stones': handleStones,
  '/story/errand': handleStoryErrand,
  '/story/errand/judged': handleStoryErrandJudged,
  '/story/errand/ended': handleStoryErrandEnded,
  '/village/work': handleVillageWork, // (village.js: what the builders raise, who a newborn is, what one grown takes up)
  '/village/child': handleVillageChild,
  '/village/grown': handleVillageGrown,
  '/village/state': handleVillageState,
};

async function route(request, env, ctx) {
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

  // A world's lore is in its id (lore.js). One who is not of that world is never met there, whatever the request is for,
  // and what a sky world is answered says "Torstein's child" where the ordinary world says "the newcomer".
  const lore = loreOf(body && body.sessionId);
  const stranger = notOfThisWorld(body, lore);
  if (stranger) return badRequest(env, path, `not of this world: ${stranger}`, body);
  const response = await handler(env, body, path, ctx);
  if (lore !== 'sky') return response;
  const answer = await response.text();
  return new Response(answerForSky(answer), { status: response.status, headers: response.headers });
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
  // A new world: one named after a player ("s_<playerId>", "s_<playerId>_<save>") can only be made by that player (saves.js).
  if (!session && !sessionFitsPlayer(sessionId, playerId)) {
    await logSecurity(env, 'wrong_session', `register ${npcId}: a new world under another player's name`, sessionId, playerId);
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
    // Whoever is registered is among the living (again: a name can be given to somebody new).
    env.DB.prepare('DELETE FROM gone WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare('DELETE FROM deaths WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare('DELETE FROM stones WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    // Raw chat goes when a player leaves. If a game server crashed and never said
    // so, it goes here, a day later at most.
    env.DB.prepare('DELETE FROM turns WHERE created_at < ?').bind(now - CHAT_KEPT_AT_MOST_MS),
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
  const { sessionId, playerId, npcId, message, scene, speaker, said } = checked.value;
  const aboutId = whoSpeaks(speaker, npcId, namer({ playerId })).about || playerId;
  // A game that can carry out what a talk leads to says so, and says which places and people there are (errands.js).
  const doing = readPlanScene(body.scene);
  if (!doing) return badRequest(env, path, 'bad scene', body);
  // What they really did to the one they talk with, as the game saw it (a key, or "none"): deeds.js.
  const did = readDid(body.scene);
  if (did === null) return badRequest(env, path, 'bad scene', body);
  // What the one spoken to is and can do beyond a mortal, and whether the one who speaks is the god who raised them (own.js).
  const own = readOwn(body.scene, loreOf(sessionId));
  if (!own) return badRequest(env, path, 'bad scene', body);
  const lord = Boolean(own.under) && aboutId === own.under;
  // What they know of the night walker's case, or hide of it (case.js). Nobody else than the player asks about it.
  const asked = readCase(body.scene);
  if (asked === null) return badRequest(env, path, 'bad scene', body);
  const theCase = doing.plan && !doing.bound && aboutId === playerId ? asked : undefined;

  const npc = await loadNpc(env, sessionId, npcId);
  if (!npc) return json({ error: 'npc_not_found' }, 404);
  if (npc.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', `message to ${npcId}`, sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }

  // The month's money is gone. Thinking stopped long before this.
  if (await monthIsSpent(env)) return json({ error: 'rate_limited', reason: 'month_budget' }, 429);

  // Check and count in one step, so a burst of parallel messages cannot all
  // slip past the limits. Counted before the call, so a failing or slow
  // Claude still uses allowance.
  const verdict = await reserveCall(env, playerId);
  if (!verdict.ok) {
    if (verdict.reason !== 'cooldown') await logSecurity(env, 'rate_limited', verdict.reason, sessionId, playerId);
    return json({ error: 'rate_limited', reason: verdict.reason }, 429);
  }

  // Somebody else has begun to speak (a god, after the player). The old talk is
  // over; what was said there must not be mixed into this one.
  const talk = await env.DB.prepare('SELECT speaker FROM talks WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId).first();
  if ((talk ? talk.speaker : 'self') !== speaker) {
    await env.DB.prepare('DELETE FROM turns WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId).run();
  }

  const [memoryRows, turnRows, mind, nameRows, toldRows, newsRows, storyRows, placeRows, goneRows, beliefRows, viewRow, pageRow, thingRow, regardRow] = await Promise.all([
    // (the list below ends with what this one has come to hold true)
    env.DB.prepare(
      `SELECT id, about, event_type, mood, importance, note, game_day FROM memories
       WHERE session_id = ? AND npc_id = ? ORDER BY importance DESC, id DESC LIMIT ?`,
    ).bind(sessionId, npcId, MEMORIES_CONSIDERED).all(),
    env.DB.prepare(
      'SELECT role, text FROM turns WHERE session_id = ? AND npc_id = ? ORDER BY id DESC LIMIT ?',
    ).bind(sessionId, npcId, TURNS_SENT_TO_CLAUDE).all(),
    env.DB.prepare('SELECT mood, thought FROM minds WHERE session_id = ? AND npc_id = ? AND updated_at > ?')
      .bind(sessionId, npcId, Date.now() - MIND_LIMITS.freshMs).first(),
    peopleStatement(env, sessionId).all(),
    env.DB.prepare(
      `SELECT listener, say, reply FROM tellings
       WHERE session_id = ? AND speaker = ? AND told_on IS NOT NULL ORDER BY id DESC LIMIT ?`,
    ).bind(sessionId, npcId, TOLD_SENT_TO_CLAUDE).all(),
    ...worldStatements(env, sessionId).map((q) => q.all()),
    placesStatement(env, sessionId).all(),
    goneStatement(env, sessionId).all(),
    env.DB.prepare('SELECT about, belief, mood, game_day FROM beliefs WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId).all(),
    keptStatement(env, sessionId, viewKey(aboutId)).first(),
    // (a keeper of the world's book knows the page they wrote last; and what the thing last judged of the one who speaks)
    env.DB.prepare("SELECT title, text, game_day FROM pages WHERE session_id = ? AND npc_id = ? AND text != '' ORDER BY id DESC LIMIT 1").bind(sessionId, npcId).first(),
    env.DB.prepare("SELECT verdict FROM gatherings WHERE session_id = ? AND kind = 'thing' AND about = ? AND state = 'over' ORDER BY id DESC LIMIT 1").bind(sessionId, aboutId).first(),
    // (how far they trust the one who speaks, from the talks before; a god is trusted through faith instead)
    env.DB.prepare('SELECT level, game_day, moved FROM regards WHERE session_id = ? AND npc_id = ? AND about = ?').bind(sessionId, npcId, aboutId).first().catch(() => null),
  ]);
  const trusts = doing.plan && !isGod(aboutId);
  // (the one who speaks is the one the village has a view of: only the newcomer, a god or an old man from the road)
  const view = aboutId !== playerId && !isGuest(aboutId) ? null : await villageView(env, sessionId, aboutId, scene.gameDay, viewRow);

  const memories = pickMemories(memoryRows.results.map(toMemory), {
    aboutId, today: scene.gameDay, limit: MEMORIES_SENT_TO_CLAUDE,
  });

  const names = Object.fromEntries(nameRows.results.map((r) => [r.npc_id, r.name]));
  // Whom one can fetch or carry word to: the living, and only those the game says are in the world now.
  const folk = otherPeople(nameRows.results, npcId, goneRows.results, scene.gameDay)
    .filter((p) => !p.gone && (doing.folk === null || doing.folk.includes(p.id)));
  const planScene = { ...scene, places: doing.places, people: doing.people, acts: doing.acts, pastimes: doing.pastimes, eyes: doing.eyes, cries: doing.cries, bound: doing.bound };

  // What they are up to today (whims.js): not for one whose mind a power holds, nor for an older game.
  const whim = doing.bound || !doing.plan ? [] : whimLines(whimOf({
    npcId, day: scene.gameDay, lord: masterOf(own),
    others: otherPeople(nameRows.results, npcId, goneRows.results, scene.gameDay).filter((p) => !p.gone).map((p) => p.name),
  }), { talk: true });

  const history = turnsToMessages(turnRows.results.reverse());
  // Only the first line of a talk can be an answer to what the character called out.
  const opening = turnRows.results.length === 0 ? said : '';
  const input = await askCharacter(env, {
    npc,
    world: sessionId,
    messages: [...history, {
      role: 'user',
      content: buildUserContent({
        message, scene, memories, playerId, npcId, speaker, mind,
        made: madeOf(JSON.parse(npc.core)),
        names,
        plan: doing.plan ? planLines({ scene: planScene, playerId, who: aboutId, folk }) : null,
        did: [...(trusts && regardRow ? [regardLine(regardRow.level)] : []), ...didLines(did, aboutId, namer({ playerId, names })), ...boundLines(doing.bound), ...whim, ...ownLines(own, { nameOf: namer({ playerId, names }), lord, talk: doing.plan, whoId: aboutId === playerId ? NEWCOMER : aboutId }), ...farLines(FARS.includes(body.scene.far) ? body.scene.far : ''), ...caseLines(theCase)],
        beliefs: [
          ...beliefLines(
            pickBeliefs(beliefRows.results.map(toBelief), { nearIds: [aboutId], limit: NIGHT_LIMITS.inATalk }),
            namer({ playerId, names: Object.fromEntries(nameRows.results.map((r) => [r.npc_id, r.name])) }),
          ),
          ...pageLines(pageRow ? { title: pageRow.title, text: pageRow.text, gameDay: pageRow.game_day } : null, keeperOf(JSON.parse(npc.core))),
        ],
        told: toldRows.results.reverse(),
        said: opening,
        world: [
          ...villageLines({ people: otherPeople(nameRows.results, npcId, goneRows.results, scene.gameDay), places: readPlaces(placeRows.results) }),
          ...worldLines({ news: newsRows.results.map(toNews), story: storyRows.results.map(toStory), today: scene.gameDay, talk: true }),
          // (the one who speaks is the one the village has a view of)
          ...(!view ? [] : reputeLines(standingOf(view.memoryRows, view.beliefRows), { who: namer({ playerId })(aboutId), id: aboutId, talk: true, outlawed: Boolean(thingRow && thingRow.verdict === 'outlawed') })),
        ],
      }),
    }],
    tool: doing.plan ? 'npc_reply' : 'npc_act',
    purpose: 'talk',
  });
  if (!input) return json({ ...SILENT, error: 'ai_unavailable' }, 502);

  const folkIds = folk.map((p) => p.id);
  const reply = doing.plan
    ? sanitizeTalk(input, { scene: planScene, playerId, who: aboutId, listeners: doing.people.filter((id) => folkIds.includes(id)), known: folkIds, own, lord })
    : sanitizeReply(input, scene.targets, playerId);
  const then = reply.then || [];
  const nameOf = namer({ playerId, names });
  // How the line left them moves their trust a step, at most two steps a game day.
  const regard = trusts && reply.action !== 'safety_break' && !doing.bound ? reply.regard || 'same' : 'same';
  const trust = movedRegard(regardRow, regard, scene.gameDay);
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
    // If somebody else has spoken while Claude was answering, their talk is over.
    env.DB.prepare(
      `DELETE FROM turns WHERE session_id = ? AND npc_id = ? AND
         COALESCE((SELECT speaker FROM talks WHERE session_id = ? AND npc_id = ?), 'self') <> ?`,
    ).bind(sessionId, npcId, sessionId, npcId, speaker),
    env.DB.prepare(
      `INSERT INTO talks (session_id, npc_id, speaker) SELECT ?, ?, ? ${WHILE_HERE}
       ON CONFLICT(session_id, npc_id) DO UPDATE SET speaker = excluded.speaker`,
    ).bind(sessionId, npcId, speaker, sessionId),
    ...(opening ? [addTurn(env, sessionId, npcId, 'opener', opening, now)] : []),
    addTurn(env, sessionId, npcId, 'player', withDid(message, did), now),
    // (what they then did stands with what they said, so that they know it in the next line and in the memory of the talk)
    addTurn(env, sessionId, npcId, 'npc', (reply.say || '...') + (then.length ? ` (I set out to ${planWords(then, nameOf, aboutId)}. It is not done yet.)` : '') + (doing.bound ? ' (A power held my mind as I spoke: this was not my will.)' : ''), now),
    env.DB.prepare(
      `DELETE FROM turns WHERE session_id = ? AND npc_id = ? AND id NOT IN
         (SELECT id FROM turns WHERE session_id = ? AND npc_id = ? ORDER BY id DESC LIMIT ?)`,
    ).bind(sessionId, npcId, sessionId, npcId, TURNS_KEPT),
    env.DB.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?').bind(now, sessionId),
    ...(trust.changed ? [regardUpsert(env, sessionId, npcId, aboutId, trust, scene.gameDay, now)] : []),
  ]);
  if (!doing.plan) return json(reply);
  // (regard: how the line left them, for the game to show; trust: where it stands now, 0 to 10)
  // (told: which one of the things they know of the case was said just now: the game writes it in the player's book)
  const told = theCase ? { told: (reply.action !== 'refuse' && reply.say && toldOf(input, theCase)) || TOLD_NONE } : {};
  const felt = { ...(trusts ? { regard, trust: trust.level, moved: trust.changed } : {}), ...told };
  if (then.length === 0) return json({ say: reply.say, action: reply.action, target: null, then: [], errandId: null, ...felt });

  // The plan is kept as an errand until the game says how it went. A new plan takes the place of the old one,
  // and of gossip that was never spoken. Word carried to a villager is told as any other gossip (/npc/told), and one who is
  // fetched is told who asks for them in the same way.
  const carried = then.filter((s) => s.do === 'talk_to' || s.do === 'fetch');
  const allMemories = memoryRows.results.map(toMemory);
  const done = await env.DB.batch([
    env.DB.prepare("UPDATE errands SET state = 'dropped' WHERE session_id = ? AND npc_id = ? AND state = 'open'").bind(sessionId, npcId),
    env.DB.prepare('DELETE FROM tellings WHERE session_id = ? AND speaker = ? AND told_on IS NULL').bind(sessionId, npcId),
    env.DB.prepare(
      `INSERT INTO errands (session_id, npc_id, asker, steps, state, game_day, created_at)
       SELECT ?, ?, ?, ?, 'open', ?, ? ${WHILE_HERE} RETURNING id`,
    ).bind(sessionId, npcId, aboutId, JSON.stringify(keptSteps(then, doing.bound)), scene.gameDay, now, sessionId),
    ...carried.map((step) => env.DB.prepare(
      `INSERT INTO tellings (session_id, speaker, listener, about, note, say, reply, importance, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? ${WHILE_HERE} RETURNING id`,
    ).bind(
      sessionId, npcId, step.with, step.about || (step.do === 'fetch' ? aboutId : npcId),
      cutAtWord(step.say ? `${npc.name} told me: ${step.say}` : `${npc.name} came to fetch me: ${nameOf(aboutId)} asks for me.`, 200),
      step.say, step.reply, gossipWeight(step.about, allMemories), now, sessionId,
    )),
  ]);
  const errand = done[2].results[0];
  carried.forEach((step, i) => { const row = done[3 + i].results[0]; if (row) step.tellId = row.id; });

  return json({ say: reply.say, action: oldAction(reply), target: null, then, errandId: errand ? errand.id : null, ...felt });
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

  // Taking the talk and wiping it is one statement: the raw chat is gone whatever
  // happens next, and asking twice does not make two memories.
  // Whom it was with is read in the same step, so that somebody who begins to speak
  // right after does not get the memory of it.
  const [talk, taken] = await env.DB.batch([
    env.DB.prepare('SELECT speaker FROM talks WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare('DELETE FROM turns WHERE session_id = ? AND npc_id = ? RETURNING id, role, text').bind(sessionId, npcId),
  ]);
  const turns = taken.results.sort((a, b) => a.id - b.id);
  if (turns.length === 0) return json({ saved: false });

  // The summary is one more Claude call, so it also respects the limits.
  if (await monthIsSpent(env)) return json({ saved: false });
  if (!(await takeAllowance(env, `e:${playerId}`, { daily: limitsFrom(env).perPlayerDaily }))) return json({ saved: false });
  if (!(await reserveGlobal(env, Date.now(), todayUtc()))) return json({ saved: false });

  const transcript = turns
    .map((t) => (t.role === 'player' ? `They said: ${saidWithDid(t.text)}`
      : `${t.role === 'opener' ? 'You spoke first and said' : 'You said'}: ${t.text}`))
    .join('\n');

  // Whom was the talk with? The backend knows; the AI does not get to decide.
  const nameOf = namer({ playerId });
  const speaker = whoSpeaks(talk.results.length ? talk.results[0].speaker : 'self', npcId, nameOf);

  const input = await askCharacter(env, {
    npc,
    world: sessionId,
    messages: [{
      role: 'user',
      content:
        `The talk with ${nameOf(speaker.about || playerId)} is over. This is what was said:\n\n${transcript}\n\n` +
        'Use the write_memory tool to record how you will remember it, from your own point of view. ' +
        // One who spoke with a god in the god's own shape knows it was the god, and remembers it so.
        (isGod(speaker.about)
          ? `It was ${presenceOf(speaker.about)}. That is no claim of theirs: you saw it with your own eyes, and you remember that you ` +
            'spoke with the god, by name. What the god said about other things you write as what the god said. '
          : 'Write what they claimed as a claim, never as a fact. ') +
        'Never copy their words exactly.',
    }],
    tool: 'write_memory',
    purpose: 'memory',
  });

  const memory = sanitizeMemory(input);
  if (!memory) return json({ saved: false });

  // Walking away often means leaving the game. With KEEP_CHAT_MEMORY the memory
  // of that last talk is wanted; without it, nothing may come in after the wipe.
  const saved = await env.DB.prepare(
    `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
     SELECT ?, ?, 'chat', ?, ?, ?, ?, ?, ?, ? ${env.KEEP_CHAT_MEMORY === 'true' ? '' : WHILE_HERE} RETURNING id`,
  ).bind(
    sessionId, npcId, speaker.about || playerId, memory.eventType, memory.mood, memory.importance, memory.note, gameDay, Date.now(),
    ...(env.KEEP_CHAT_MEMORY === 'true' ? [] : [sessionId]),
  ).first();
  return json({ saved: saved !== null });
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
// POST /session/end   The player left. Raw chat always goes. Chat memories,
// gossip, thoughts and prayers go too unless KEEP_CHAT_MEMORY is "true" (which, on Roblox, means an 18+ game).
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
    env.DB.prepare('DELETE FROM talks WHERE session_id = ?').bind(sessionId),
    env.DB.prepare('DELETE FROM tellings WHERE session_id = ? AND told_on IS NULL').bind(sessionId),
    env.DB.prepare('DELETE FROM rate_limits WHERE substr(key, 1, ?) = ?').bind(sessionId.length + 3, `t:${sessionId}:`),
    env.DB.prepare('DELETE FROM kept WHERE session_id = ?').bind(sessionId),
    env.DB.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').bind(Date.now(), sessionId),
  ];
  if (env.KEEP_CHAT_MEMORY !== 'true') {
    // Everything an AI wrote that may hold something a player said.
    statements.push(
      env.DB.prepare("DELETE FROM memories WHERE session_id = ? AND source IN ('chat', 'gossip')").bind(sessionId),
      env.DB.prepare('DELETE FROM minds WHERE session_id = ?').bind(sessionId),
      // (beliefs are boiled down from those memories: they go the same way)
      env.DB.prepare('DELETE FROM beliefs WHERE session_id = ?').bind(sessionId),
      env.DB.prepare('DELETE FROM nights WHERE session_id = ?').bind(sessionId),
      env.DB.prepare('DELETE FROM tellings WHERE session_id = ?').bind(sessionId),
      env.DB.prepare('DELETE FROM prayers WHERE session_id = ?').bind(sessionId),
      env.DB.prepare('DELETE FROM prayer_counts WHERE session_id = ?').bind(sessionId),
      env.DB.prepare('DELETE FROM prayer_echoes WHERE session_id = ?').bind(sessionId),
      // (trust that grew out of talks nobody remembers any more goes with them)
      env.DB.prepare('DELETE FROM regards WHERE session_id = ?').bind(sessionId),
      // (errands for the story screen are written from what a villager remembers of talks)
      env.DB.prepare('DELETE FROM story_errands WHERE session_id = ?').bind(sessionId),
      env.DB.prepare('DELETE FROM story_errand_ends WHERE session_id = ?').bind(sessionId),
    );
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

  if (path === '/admin/spend') {
    const rows = await env.DB.prepare('SELECT day, purpose, calls, micro_usd FROM spend ORDER BY day DESC, purpose LIMIT 200').all();
    const month = await spendThisMonth(env);
    return json({
      month: { spentUsd: month.spentMicro / 1e6, budgetUsd: month.budgetUsd },
      days: rows.results.map((r) => ({ day: r.day, purpose: r.purpose, calls: r.calls, usd: r.micro_usd / 1e6 })),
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

// One line of chat, kept only while the player is here.
function addTurn(env, sessionId, npcId, role, text, at) {
  return env.DB.prepare(`INSERT INTO turns (session_id, npc_id, role, text, created_at) SELECT ?, ?, ?, ?, ? ${WHILE_HERE}`)
    .bind(sessionId, npcId, role, text, at, sessionId);
}

// Stored turns become alternating user/assistant messages. The list must
// start with the player, so a leading NPC line is dropped. What the character
// said before the player had spoken (role "opener") goes into the player's
// first message instead.
function turnsToMessages(turns) {
  const opener = turns[0] && turns[0].role === 'opener' ? turns[0].text : '';
  const list = (turns[0] && turns[0].role !== 'player' ? turns.slice(1) : turns).filter((t) => t.role !== 'opener');
  return list.map((t, i) => (t.role === 'player'
    ? { role: 'user', content: `${i === 0 && opener ? `${openingLine(opener)}\n` : ''}${saidWithDid(t.text)}` }
    : { role: 'assistant', content: t.text }));
}

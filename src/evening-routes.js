// The evening in the database: see evening.js for the rules and the wording.

import { namer } from './lib.js';
import { json, badRequest, toMemory, takeAllowance, askCharacter, spendThisMonth, loadNpc, WHILE_HERE } from './common.js';
import { ownWorld } from './world-routes.js';
import { budgetPace, cutAtWord, gossipWeight } from './minds.js';
import { causeWords } from './deaths.js';
import {
  EVENING, OVERHEARD, STONE,
  validateEveningRequest, validateHeldRequest, validateOverheardRequest, validateStoneRequest, validateStonesRequest,
  eveningTool, eveningForm, gatherDeeds, subjectOf, buildEveningContent, sanitizeEvening, heardMemory, tellerMemory,
  overheardTool, pickTopic, memoriesOf, otherBegins, buildOverheardContent, sanitizeOverheard,
  stoneTool, raisersOf, firstLine, plainWords, buildStoneContent, sanitizeStone, stoneMemory, toStone,
} from './evening.js';

// An evening is the first thing to go when money is short: talks and thoughts come before it.
async function moneyIsShort(env) {
  const now = new Date();
  const budget = budgetPace({
    ...(await spendThisMonth(env)),
    dayOfMonth: now.getUTCDate(),
    daysInMonth: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate(),
  });
  return !budget.ok || budget.pace !== 1;
}

// (one that was begun and never finished, because the server went down in the middle, is begun anew after this long)
const UNFINISHED_MS = 120_000;

const readCore = (row) => { try { return JSON.parse(row.core) || {}; } catch { return {}; } };
const whoIs = (row) => { const core = readCore(row); return { id: row.npc_id, name: row.name, job: core.job, temper: core.personality }; };
const marks = (list) => list.map(() => '?').join(', ') || "''";

// Those named who are of this world and alive.
const livingStatement = (env, sessionId, list) => env.DB.prepare(
  `SELECT npc_id, name, kind, core FROM npcs WHERE session_id = ? AND npc_id IN (${marks(list)})
   AND npc_id NOT IN (SELECT npc_id FROM gone WHERE session_id = ?)`,
).bind(sessionId, ...list, sessionId);

// Names for those the memories are about, beyond the ones in hand.
async function nameOthers(env, sessionId, names, list) {
  const missing = [...new Set(list)].filter((id) => typeof id === 'string' && id && !Object.hasOwn(names, id)).slice(0, 40);
  if (!missing.length) return;
  const rows = await env.DB.prepare(`SELECT npc_id, name FROM npcs WHERE session_id = ? AND npc_id IN (${marks(missing)})`).bind(sessionId, ...missing).all();
  for (const r of rows.results) names[r.npc_id] = r.name;
}

// ---------------------------------------------------------------------------
// POST /world/evening   { sessionId, playerId, gameDay, teller, present: [npcId] }
// One telling a game day: asked again the same day, the same one comes back.
// Returns { id, form, title, lines, calls: [{ who, after, say }], about, held, again }.
// ---------------------------------------------------------------------------

const toEvening = (r, again) => ({
  id: r.id, form: r.form, title: r.title, lines: JSON.parse(r.lines), calls: JSON.parse(r.calls), about: r.about || null, teller: r.npc_id, held: r.heard > 0, again,
});

export async function handleEvening(env, body, path) {
  const checked = validateEveningRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, gameDay, teller, present } = checked.value;
  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;

  await env.DB.prepare("DELETE FROM evenings WHERE session_id = ? AND title = '' AND created_at < ?").bind(sessionId, Date.now() - UNFINISHED_MS).run();
  const [pastRows, folk, eventRows, storyRows, pageRows] = (await env.DB.batch([
    env.DB.prepare('SELECT * FROM evenings WHERE session_id = ? AND game_day <= ? ORDER BY game_day DESC LIMIT 2').bind(sessionId, gameDay),
    livingStatement(env, sessionId, [teller, ...present]),
    env.DB.prepare('SELECT id, text, place, weight, far, game_day FROM happenings WHERE session_id = ? ORDER BY id DESC LIMIT 30').bind(sessionId),
    env.DB.prepare('SELECT id, title, knows, game_day FROM story WHERE session_id = ? ORDER BY id DESC LIMIT ?').bind(sessionId, EVENING.storyIn),
    env.DB.prepare("SELECT title, text, game_day FROM pages WHERE session_id = ? AND npc_id = ? AND text != '' ORDER BY id DESC LIMIT 1").bind(sessionId, teller),
  ])).map((r) => r.results);

  const tonight = pastRows.find((r) => r.game_day === gameDay);
  if (tonight) return tonight.title ? json(toEvening(tonight, true)) : json({ error: 'being_told' }, 409);
  const last = pastRows.find((r) => r.title && r.game_day < gameDay) || null;
  const one = folk.find((r) => r.npc_id === teller);
  if (!one) return json({ error: 'npc_not_found' }, 404);
  const listeners = folk.filter((r) => r.npc_id !== teller).map(whoIs);
  if (!listeners.length) return json({ error: 'nobody_there' }, 409);

  if (await moneyIsShort(env)) return json({ error: 'rate_limited', reason: 'month_budget' }, 429);
  if (!(await takeAllowance(env, `ev:${playerId}`, { daily: EVENING.perDay }))) return json({ error: 'rate_limited', reason: 'evenings_daily' }, 429);

  // Begun first, empty, and only one request can begin it: two servers at once do not both pay.
  const begun = await env.DB.prepare(
    `INSERT INTO evenings (session_id, game_day, npc_id, form, created_at) SELECT ?, ?, ?, '', ? ${WHILE_HERE}
     ON CONFLICT(session_id, game_day) DO NOTHING RETURNING id`,
  ).bind(sessionId, gameDay, teller, Date.now(), sessionId).first();
  if (!begun) return json({ error: 'being_told' }, 409);

  // What is new since the last telling, and not older than some days.
  const from = Math.max(gameDay - EVENING.eventDays, last ? last.game_day : 0);
  const events = eventRows.map((r) => ({ id: r.id, text: r.text, place: r.place, weight: r.weight, far: r.far === 1, gameDay: r.game_day }))
    .filter((e) => e.gameDay <= gameDay && e.gameDay >= from && e.id > (last ? last.upto : 0))
    .sort((a, b) => b.weight - a.weight || b.id - a.id).slice(0, EVENING.eventsIn).sort((a, b) => a.id - b.id);
  const story = storyRows.map((r) => ({ id: r.id, title: r.title, knows: r.knows, gameDay: r.game_day }))
    .filter((s) => s.gameDay <= gameDay && s.gameDay >= from && s.id > (last ? last.story_upto : 0)).reverse();
  const around = [teller, ...listeners.map((p) => p.id)];
  const deedRows = (await env.DB.prepare(
    `SELECT npc_id, about, mood, importance, note, game_day FROM memories
     WHERE session_id = ? AND npc_id IN (${marks(around)}) AND source = 'game' AND event_type IN ('saw_deed', 'done_to_me', 'raised', 'kin_raised', 'knew_raised')
       AND game_day BETWEEN ? AND ? AND id > ? ORDER BY importance DESC, id DESC LIMIT 60`,
  ).bind(sessionId, ...around, Math.max(0, gameDay - EVENING.deedDays), gameDay, last ? last.memory_upto : 0).all()).results;
  const deeds = gatherDeeds(deedRows.map((r) => ({ npcId: r.npc_id, about: r.about, mood: r.mood, importance: r.importance, note: r.note, gameDay: r.game_day })));

  const names = Object.fromEntries(folk.map((r) => [r.npc_id, r.name]));
  await nameOthers(env, sessionId, names, deeds.map((d) => d.about));
  const nameOf = namer({ playerId, names });
  const form = eveningForm({ events, story, deeds, today: gameDay });
  const page = pageRows[0] && gameDay - pageRows[0].game_day <= EVENING.eventDays ? pageRows[0] : null;
  const told = sanitizeEvening(await askCharacter(env, {
    npc: one, world: sessionId, only: eveningTool(), tool: 'npc_evening', purpose: 'evening', room: EVENING.room,
    messages: [{ role: 'user', content: buildEveningContent({ form, today: gameDay, events, story, deeds, page, last: last && last.title, present: listeners, nameOf }) }],
  }), { present: listeners.map((p) => p.id) });
  if (!told) {
    await env.DB.prepare("DELETE FROM evenings WHERE id = ? AND title = ''").bind(begun.id).run();
    return json({ error: 'ai_unavailable' }, 502);
  }
  const about = form === 'deed' ? subjectOf(deeds) : null;
  // (the newest row of memories there is: what is remembered after this is for the next telling)
  const row = await env.DB.prepare(
    `UPDATE evenings SET form = ?, title = ?, lines = ?, calls = ?, about = ?, upto = ?, story_upto = ?,
       memory_upto = COALESCE((SELECT MAX(id) FROM memories), 0) WHERE id = ? RETURNING *`,
  ).bind(
    form, told.title, JSON.stringify(told.lines), JSON.stringify(told.calls), about || '',
    eventRows.length ? eventRows[0].id : 0, storyRows.length ? storyRows[0].id : 0, begun.id,
  ).first();
  // (the save was deleted while the skald was thinking)
  return row ? json(toEvening(row, false)) : json({ error: 'session_over' }, 409);
}

// ---------------------------------------------------------------------------
// POST /world/evening/held   { sessionId, playerId, gameDay, id, present: [npcId] }
// It was told to the end, and these heard it. Each keeps it, once.
// ---------------------------------------------------------------------------

export async function handleEveningHeld(env, body, path) {
  const checked = validateHeldRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, gameDay, id, present } = checked.value;
  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;
  const row = await env.DB.prepare("SELECT id, npc_id, form, title, about, heard FROM evenings WHERE session_id = ? AND id = ? AND title != ''").bind(sessionId, id).first();
  if (!row) return json({ error: 'evening_not_found' }, 404);
  if (row.heard > 0) return json({ ok: true, again: true });

  const folk = (await livingStatement(env, sessionId, [row.npc_id, ...present]).all()).results;
  const teller = folk.find((r) => r.npc_id === row.npc_id);
  const heard = folk.filter((r) => r.npc_id !== row.npc_id);
  if (!teller || !heard.length) return json({ ok: true, heard: 0 });
  const stamp = Date.now();
  const keep = (npcId, about, m) => env.DB.prepare(
    `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
     SELECT ?, ?, 'game', ?, 'gathering', ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM evenings WHERE id = ? AND heard = 0)`,
  ).bind(sessionId, npcId, about, m.mood, m.importance, m.note, gameDay, stamp, row.id);
  const theirs = heardMemory({ teller: teller.name, title: row.title, form: row.form });
  await env.DB.batch([
    ...heard.map((r) => keep(r.npc_id, row.npc_id, theirs)),
    keep(row.npc_id, row.npc_id, tellerMemory({ title: row.title, heard: heard.length === 1 ? 'One' : `${heard.length} of us` })),
    env.DB.prepare('UPDATE evenings SET heard = ? WHERE id = ? AND heard = 0').bind(heard.length, row.id),
  ]);
  return json({ ok: true, heard: heard.length });
}

// ---------------------------------------------------------------------------
// POST /world/overheard   { sessionId, playerId, gameDay, a, b, hour?, about? }
// Two villagers whisper. about: whom it must be about (the game may ask for it); otherwise the one who weighs most in what
// the two remember from the last days. Returns { id, about, lines: [{ who, say }], hush }, or { lines: null } when they
// have nothing to whisper about (no call is made then). id goes to /npc/told when it was said to the end.
// ---------------------------------------------------------------------------

export async function handleOverheard(env, body, path) {
  const checked = validateOverheardRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, gameDay, hour } = checked.value;
  let { a, b } = checked.value;
  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;

  let npc = await loadNpc(env, sessionId, a);
  if (npc && npc.ended_at !== null) return json({ error: 'session_over' }, 409);
  const remembered = (id) => env.DB.prepare(
    `SELECT id, source, about, event_type, mood, importance, note, game_day FROM memories WHERE session_id = ? AND npc_id = ? ORDER BY importance DESC, id DESC LIMIT 80`,
  ).bind(sessionId, id);
  const held = (id) => env.DB.prepare('SELECT about, belief FROM beliefs WHERE session_id = ? AND npc_id = ?').bind(sessionId, id);
  const [folk, mineRows, theirRows, myBeliefs, theirBeliefs, latelyRows] = (await env.DB.batch([
    livingStatement(env, sessionId, [a, b]), remembered(a), remembered(b), held(a), held(b),
    env.DB.prepare(
      `SELECT about FROM tellings WHERE session_id = ? AND ((speaker = ? AND listener = ?) OR (speaker = ? AND listener = ?)) AND told_on > ? ORDER BY id DESC LIMIT 8`,
    ).bind(sessionId, a, b, b, a, gameDay - OVERHEARD.again),
  ])).map((r) => r.results);
  let other = folk.find((r) => r.npc_id === b);
  if (!npc || !other || !folk.some((r) => r.npc_id === a)) return json({ error: 'npc_not_found' }, 404);

  const mine = mineRows.map(toMemory);
  const theirs = theirRows.map(toMemory);
  const about = checked.value.about || pickTopic({ a, b, mine, theirs, lately: latelyRows.map((r) => r.about), today: gameDay });
  let mineOf = about ? memoriesOf(mine, about) : [];
  let theirsOf = about ? memoriesOf(theirs, about) : [];
  if (!about || mineOf.length + theirsOf.length === 0) return json({ lines: null, reason: 'nothing_to_tell' });
  let [held1, held2, weighed] = [myBeliefs, theirBeliefs, mine];
  if (otherBegins(mineOf, theirsOf)) {
    [a, b, npc, other] = [b, a, other, folk.find((r) => r.npc_id === a)];
    [mineOf, theirsOf, held1, held2, weighed] = [theirsOf, mineOf, theirBeliefs, myBeliefs, theirs];
  }

  if (await moneyIsShort(env)) return json({ error: 'rate_limited', reason: 'month_budget' }, 429);
  if (!(await takeAllowance(env, `ov:${playerId}`, { daily: OVERHEARD.perDay, cooldownMs: cooldown(env) }))) return json({ error: 'rate_limited', reason: 'overheard' }, 429);

  const names = Object.fromEntries(folk.map((r) => [r.npc_id, r.name]));
  await nameOthers(env, sessionId, names, [about]);
  const nameOf = namer({ playerId, names });
  const believes = (rows) => rows.filter((r) => r.about === about).slice(0, OVERHEARD.beliefsIn).map((r) => r.belief);
  const talk = sanitizeOverheard(await askCharacter(env, {
    npc, world: sessionId, only: overheardTool(), tool: 'npc_overheard', purpose: 'evening',
    messages: [{
      role: 'user',
      content: buildOverheardContent({
        today: gameDay, hour, other: whoIs(other), about, mine: mineOf, theirs: theirsOf,
        beliefs: believes(held1), otherBeliefs: believes(held2), nameOf,
      }),
    }],
  }));
  if (!talk) return json({ error: 'ai_unavailable' }, 502);

  const mySay = talk.lines.filter((l) => l.you).map((l) => l.say);
  const theirSay = talk.lines.filter((l) => !l.you).map((l) => l.say);
  const row = await env.DB.prepare(
    `INSERT INTO tellings (session_id, speaker, listener, about, note, say, reply, importance, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? ${WHILE_HERE} RETURNING id`,
  ).bind(
    sessionId, a, b, about, cutAtWord(`${npc.name} told me, when nobody heard: ${talk.gist}`, 200),
    cutAtWord(mySay.join(' '), 300), cutAtWord(theirSay.join(' '), 300), gossipWeight(about, weighed), Date.now(), sessionId,
  ).first();
  if (!row) return json({ error: 'session_over' }, 409);
  return json({ id: row.id, about, lines: talk.lines.map((l) => ({ who: l.you ? a : b, say: l.say })), hush: talk.hush });
}
const cooldown = (env) => (env.THINK_COOLDOWN_MS === '0' ? 0 : OVERHEARD.cooldownMs);

// ---------------------------------------------------------------------------
// POST /world/stone   { sessionId, playerId, gameDay, npcId }   the words on the stone over one who is dead.
// One stone for each: asked again, the same comes back. A god may still call them back for an hour: then the stone goes (handleRaised),
// and those who raised it remember that they did.
// ---------------------------------------------------------------------------

export async function handleStone(env, body, path) {
  const checked = validateStoneRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, gameDay, npcId } = checked.value;
  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;

  await env.DB.prepare("DELETE FROM stones WHERE session_id = ? AND npc_id = ? AND line = '' AND created_at < ?").bind(sessionId, npcId, Date.now() - UNFINISHED_MS).run();
  const [stood, deathRows, deadRows, mournRows, aboutRows] = (await env.DB.batch([
    env.DB.prepare('SELECT * FROM stones WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare('SELECT name, game_day, how, killer, thing, age, forgot FROM deaths WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare('SELECT npc_id, name, kind, core FROM npcs WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare(
      `SELECT m.npc_id, m.note, n.name, n.kind, n.core FROM memories m JOIN npcs n ON n.session_id = m.session_id AND n.npc_id = m.npc_id
       WHERE m.session_id = ? AND m.about = ? AND m.source = 'game' AND m.event_type = 'kin_died'
         AND m.npc_id NOT IN (SELECT npc_id FROM gone WHERE session_id = ?) LIMIT 12`,
    ).bind(sessionId, npcId, sessionId),
    env.DB.prepare(
      `SELECT id, source, about, event_type, mood, importance, note, game_day FROM memories
       WHERE session_id = ? AND about = ? AND source = 'game' AND event_type IN ('saw_deed', 'done_to_me', 'raised', 'kin_raised') ORDER BY importance DESC, id DESC LIMIT ?`,
    ).bind(sessionId, npcId, STONE.memoriesIn * 4),
  ])).map((r) => r.results);
  if (stood[0] && stood[0].line) return json({ ...toStone(stood[0]), again: true });
  if (stood[0]) return json({ error: 'being_cut' }, 409);
  const death = deathRows[0];
  if (!death) return json({ error: 'not_dead' }, 404);

  const name = death.name || (deadRows[0] && deadRows[0].name) || 'one of us';
  const raisers = raisersOf(mournRows.map((r) => ({ id: r.npc_id, name: r.name, note: r.note, kind: r.kind, core: r.core })));
  const names = { [npcId]: name };
  await nameOthers(env, sessionId, names, [death.killer, ...raisers.map((r) => r.id)]);
  const nameOf = namer({ playerId, names });
  const cause = causeWords({ how: death.how, age: death.age, thing: death.thing }, death.killer ? nameOf(death.killer) : '');
  const line = firstLine({ name, raisers });

  const begun = await env.DB.prepare(
    `INSERT INTO stones (session_id, npc_id, name, game_day, created_at) SELECT ?, ?, ?, ?, ? ${WHILE_HERE} ON CONFLICT(session_id, npc_id) DO NOTHING RETURNING npc_id`,
  ).bind(sessionId, npcId, name, gameDay, Date.now(), sessionId).first();
  if (!begun) return json({ error: 'being_cut' }, 409);

  let words = null;
  if (!(await moneyIsShort(env)) && (await takeAllowance(env, `st:${playerId}`, { daily: STONE.perDay }))) {
    const seen = [...new Map(aboutRows.map((r) => [r.note, toMemory(r)])).values()].slice(0, STONE.memoriesIn);
    const cutter = raisers[0]
      ? { name: raisers[0].name, kind: raisers[0].kind, core: raisers[0].core }
      : { name: 'the one who cuts the runes', kind: 'mortal', core: JSON.stringify({ job: 'rune carver', personality: 'sparing with words' }) };
    words = sanitizeStone(await askCharacter(env, {
      npc: cutter, world: sessionId, only: stoneTool(), tool: 'npc_stone', purpose: 'evening',
      messages: [{
        role: 'user',
        content: buildStoneContent({
          today: gameDay, dead: { name, job: deadRows[0] ? readCore(deadRows[0]).job : '' }, cause, day: death.game_day, memories: seen, line, nameOf,
        }),
      }],
    }));
  }
  // (a stone is raised also when nobody can be asked: with words such as stand on many)
  if (!words) words = plainWords(death.how);

  const stamp = Date.now();
  const done = await env.DB.batch([
    env.DB.prepare('UPDATE stones SET line = ?, words = ?, raisers = ? WHERE session_id = ? AND npc_id = ? RETURNING *')
      .bind(line, words, raisers.map((r) => r.id).join(','), sessionId, npcId),
    ...raisers.map((r) => {
      const m = stoneMemory({ dead: name, tie: r.tie, words, alone: raisers.length === 1 });
      return env.DB.prepare(
        `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at) VALUES (?, ?, 'game', ?, 'gathering', ?, ?, ?, ?, ?)`,
      ).bind(sessionId, r.id, npcId, m.mood, m.importance, m.note, gameDay, stamp);
    }),
    // (the village knows it stands there)
    env.DB.prepare(
      `INSERT INTO happenings (session_id, kind, title, text, place, weight, far, game_day, created_at)
       SELECT ?, 'other', ?, ?, '', 3, 0, ?, ? WHERE EXISTS (SELECT 1 FROM stones WHERE session_id = ? AND npc_id = ?)`,
    ).bind(sessionId, `A stone after ${name}`.slice(0, 80), `A stone with runes was raised after ${name} at the churchyard.`, gameDay, stamp, sessionId, npcId),
  ]);
  const row = done[0].results[0];
  return row ? json({ ...toStone(row), again: false }) : json({ error: 'session_over' }, 409);
}

// POST /world/stones   { sessionId, playerId }   the newest that stand, oldest first. No call to Claude.
export async function handleStones(env, body, path) {
  const checked = validateStonesRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId } = checked.value;
  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;
  const rows = await env.DB.prepare("SELECT * FROM stones WHERE session_id = ? AND line != '' ORDER BY created_at DESC LIMIT ?").bind(sessionId, STONE.kept).all();
  return json({ stones: rows.results.map(toStone).reverse() });
}

// Death (29 Dec 2026). People of the village grow old and die, are killed, or are
// taken by a god or by the night folk; the night folk themselves end by sun, stake,
// a god's hand or the hunters. The game decides every death and says so here, once.
//
//   POST /npc/died   { sessionId, playerId, npcId, gameDay, how, by?, with?, age?, kin?: [{ id, tie }], knew?: [id], hold?, final? }
//   POST /npc/raised { sessionId, playerId, npcId, gameDay, by, kin?: [{ id, tie }], knew?: [id] }
//
// What happens then:
//   - Everything the dead one carried goes: their memories, their thoughts, what they
//     had come to hold true, their trust, their faith and prayers, talks and errands.
//     A dead mind is never asked again, so nothing of it is worth keeping.
//   - What others remember OF them stays, and so does their name (the npcs row).
//   - Their kin and those who knew them well each get one memory of the death, with
//     its cause. When somebody is known to have done it, the kin remember that too.
//   - One of the night folk leaves a little in the blood: a childe (tie "sire": the
//     dead one was my sire) keeps a few of the sire's heaviest memories as its own.
//   - The row in "deaths" is all that is left of how it went (keys and counts only),
//     and the mark in "gone" tells the others that this one is dead.
//
// The hour of the gods (Martin, 29 Dec 2026): a god can call back one who has just died, so
// the game may say "hold": the village is told and mourns at once, and nothing of the dead
// one's own is touched yet. The game counts an hour of play (it stands still while nobody
// plays), and then says the same death again with "final": now their own things go, as above.
// Before that, /npc/raised takes the death back: the mark and the row go, the one who was
// dead remembers who called them back, and their kin and friends remember that they live again.
// A death that was never held, or is final, cannot be taken back.
//
// Everything comes from the game as keys and ids. The sentences are written here.
// "with" is the game's own name of a thing (an axe), never something a player typed.
// No AI is asked, so a death costs no money.

import { validateId, isInt, isPlainObject, cleanText, noTags, namer, memoryText } from './lib.js';
import { json, badRequest, toMemory } from './common.js';
import { cutAtWord } from './minds.js';
import { ownWorld } from './world-routes.js';
import { NEWS_LIMITS } from './news.js';

export const DEATH = {
  hows: ['age', 'sickness', 'killed', 'god', 'blood', 'sun', 'stake', 'hunter', 'fire', 'beast', 'cold', 'drowned', 'fell', 'storm', 'hunger', 'childbed', 'unknown'],
  // What the dead one was to the one who is left.
  ties: ['father', 'mother', 'husband', 'wife', 'son', 'daughter', 'brother', 'sister', 'kin', 'sire', 'childe'],
  near: ['father', 'mother', 'husband', 'wife', 'son', 'daughter', 'sire', 'childe'],
  // (a death somebody did, when it is known who)
  done: ['killed', 'god', 'blood', 'stake'],
  kin: 12, knew: 12, with: 24, ageMax: 5000,
  nearWeight: 10, kinWeight: 9, knewWeight: 7,
  // What a childe keeps: so many of the sire's memories, none lighter than this, each no heavier than that.
  inherit: 3, inheritFrom: 5, inheritWeight: 7, inheritNote: 240,
  // One called back from death: what it weighs for those who only knew them (kin: as the death did).
  raisedKnewWeight: 8,
};

// deaths.forgot while a death is held: nothing of the dead one's own is forgotten yet.
export const HELD = -1;

const fail = (error) => ({ ok: false, error });

export function validateDiedRequest(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const { sessionId, playerId, npcId, gameDay, how, by, age } = body;
  if (!validateId(sessionId)) return fail('bad sessionId');
  if (!validateId(playerId)) return fail('bad playerId');
  if (!validateId(npcId)) return fail('bad npcId');
  if (!isInt(gameDay, 0, 10_000_000)) return fail('bad gameDay');
  if (!DEATH.hows.includes(how)) return fail('bad how');
  if (by !== undefined && (!validateId(by) || by === npcId)) return fail('bad by');
  if (age !== undefined && !isInt(age, 0, DEATH.ageMax)) return fail('bad age');
  if (body.with !== undefined && typeof body.with !== 'string') return fail('bad with');
  for (const flag of ['hold', 'final']) if (body[flag] !== undefined && typeof body[flag] !== 'boolean') return fail(`bad ${flag}`);
  if (body.hold === true && body.final === true) return fail('hold and final');

  const kinIn = body.kin === undefined ? [] : body.kin;
  if (!Array.isArray(kinIn) || kinIn.length > DEATH.kin) return fail('bad kin');
  const kin = [];
  for (const k of kinIn) {
    if (!isPlainObject(k) || !validateId(k.id) || !DEATH.ties.includes(k.tie)) return fail('bad kin');
    if (k.id !== npcId && !kin.some((x) => x.id === k.id)) kin.push({ id: k.id, tie: k.tie });
  }
  const knewIn = body.knew === undefined ? [] : body.knew;
  if (!Array.isArray(knewIn) || knewIn.length > DEATH.knew || !knewIn.every(validateId)) return fail('bad knew');
  const knew = [...new Set(knewIn)].filter((id) => id !== npcId && !kin.some((k) => k.id === id));

  return {
    ok: true,
    value: {
      sessionId, playerId, npcId, gameDay, how, by: by || '', age: age === undefined ? null : age,
      thing: cleanText(body.with === undefined ? '' : body.with, DEATH.with).toLowerCase().trim(), kin, knew,
      hold: body.hold === true, final: body.final === true,
    },
  };
}

const TIE_WORDS = {
  father: 'My father.', mother: 'My mother.', husband: 'My husband.', wife: 'My wife.', son: 'My son.', daughter: 'My daughter.',
  brother: 'My brother.', sister: 'My sister.', kin: 'My own kin.', sire: 'My sire, whose blood made me.', childe: 'My childe, whom I made.',
};
const TIE_OF = {
  father: 'my father', mother: 'my mother', husband: 'my husband', wife: 'my wife', son: 'my son', daughter: 'my daughter',
  brother: 'my brother', sister: 'my sister', kin: 'one of my kin', sire: 'my sire', childe: 'my childe',
};

// How it went, as the village tells it. who: the name of the one who did it, or ''.
export function causeWords({ how, age = null, thing = '' }, who = '') {
  const withIt = thing ? ` with ${/^[aeiou]/.test(thing) ? 'an' : 'a'} ${noTags(thing)}` : '';
  switch (how) {
    case 'age': return age ? `Old age, after ${age} winters.` : 'Old age.';
    case 'sickness': return 'A sickness, quick and hard.';
    case 'killed': return who ? `Killed by ${who}${withIt}.` : `Killed${withIt}, and nobody saw who did it.`;
    case 'god': return who ? `Struck down by ${who}.` : 'Struck down by a god.';
    case 'blood': return who ? `Drained of blood by ${who}.` : 'Found white and empty, without a drop of blood.';
    case 'sun': return 'Burned away by the sun.';
    case 'stake': return who ? `A stake through the heart, by the hand of ${who}.` : 'A stake through the heart.';
    case 'hunter': return 'Run down and killed by hunters.';
    case 'fire': return 'Fire.';
    case 'beast': return 'A beast out of the wood.';
    case 'cold': return 'The cold.';
    case 'drowned': return 'Drowned.';
    case 'fell': return 'A fall.';
    case 'storm': return 'The storm.';
    case 'hunger': return 'Hunger.';
    case 'childbed': return 'Died in childbed.';
    default: return 'Nobody knows how.';
  }
}

// A memory for one who is left. Only the first report of a death writes any: the row in
// "deaths" comes later in the same batch, so a second report (the game asks again after a
// failed try, or two servers say it at once) finds it there and writes nothing twice.
// whileHeld: the other way round, for what is written when a held death ends (it becomes final, or
// is taken back): only while the row still says "held", so that two such reports write once.
const insertMemory = (env, sessionId, npcId, m, now, deadId, whileHeld = false) => env.DB.prepare(
  `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
   SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${whileHeld ? '' : 'NOT '}EXISTS (SELECT 1 FROM deaths WHERE session_id = ? AND npc_id = ?${whileHeld ? ` AND forgot = ${HELD}` : ''})`,
).bind(sessionId, npcId, m.source, m.about, m.eventType, m.mood, m.importance, m.note, m.gameDay, now, sessionId, deadId);

// Everything that was the dead one's own, by table. (What others hold about them is not touched:
// memories, beliefs and regards with them in "about". Pages and sagas they wrote outlive them, as books do.)
const OWN = [
  ['memories', 'npc_id'], ['minds', 'npc_id'], ['beliefs', 'npc_id'], ['nights', 'npc_id'], ['regards', 'npc_id'], ['faith', 'npc_id'],
  ['prayer_counts', 'npc_id'], ['talks', 'npc_id'], ['turns', 'npc_id'], ['errands', 'npc_id'], ['tellings', 'speaker'], ['tellings', 'listener'],
];

export async function handleDied(env, body, path) {
  const checked = validateDiedRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const d = checked.value;
  const { sessionId, playerId, npcId, gameDay } = d;

  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;

  const others = [...new Set([...d.kin.map((k) => k.id), ...d.knew, d.by].filter(Boolean))];
  const marks = others.map(() => '?').join(', ');
  const hasSire = d.kin.some((k) => k.tie === 'sire');
  const [deadRows, already, otherRows, heavy] = (await env.DB.batch([
    env.DB.prepare('SELECT npc_id, name, kind FROM npcs WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare('SELECT forgot FROM deaths WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    // Who of those named is known here, and who of them is dead already.
    env.DB.prepare(
      `SELECT n.npc_id, n.name, g.npc_id AS dead FROM npcs n LEFT JOIN gone g ON g.session_id = n.session_id AND g.npc_id = n.npc_id
       WHERE n.session_id = ? AND n.npc_id IN (${marks || "''"})`,
    ).bind(sessionId, ...others),
    env.DB.prepare(
      `SELECT id, source, about, event_type, mood, importance, note, game_day FROM memories
       WHERE session_id = ? AND npc_id = ? AND importance >= ? ORDER BY importance DESC, id DESC LIMIT ?`,
    ).bind(sessionId, npcId, DEATH.inheritFrom, hasSire && !d.hold ? DEATH.inherit : 0),
  ])).map((r) => r.results);

  const dead = deadRows[0];
  if (!dead) return json({ error: 'npc_not_found' }, 404);
  // A held death that is told again without "hold" has run out its hour: now it is final.
  const ending = already.length > 0 && already[0].forgot === HELD && !d.hold;
  if (already.length && !ending) return json(already[0].forgot === HELD ? { ok: true, new: false, held: true } : { ok: true, new: false });
  // (final: only the end of a held death. One who was called back in the meantime is not dead at all.)
  if (!already.length && d.final) return json({ ok: true, new: false });

  // Names for the sentences. Whoever a sire's memory is about may be anybody: look those up as well.
  const names = { [npcId]: dead.name };
  for (const r of otherRows) names[r.npc_id] = r.name;
  const strangers = [...new Set(heavy.map((m) => m.about))].filter((id) => validateId(id) && !Object.hasOwn(names, id));
  if (strangers.length) {
    const rows = await env.DB.prepare(
      `SELECT npc_id, name FROM npcs WHERE session_id = ? AND npc_id IN (${strangers.map(() => '?').join(', ')})`,
    ).bind(sessionId, ...strangers).all();
    for (const r of rows.results) names[r.npc_id] = r.name;
  }
  const nameOf = namer({ playerId, names });
  const living = new Set(otherRows.filter((r) => !r.dead).map((r) => r.npc_id));
  const who = d.by ? nameOf(d.by) : '';
  const cause = causeWords(d, who);
  const done = DEATH.done.includes(d.how) && d.by;
  const now = Date.now();

  const statements = [];
  let mourners = 0;
  let heirs = 0;
  for (const k of d.kin) {
    // (the one who did it mourns nobody here: what they saw and did comes with their own eyes)
    if (!living.has(k.id) || k.id === d.by) continue;
    mourners += 1;
    // (they mourned when the death was first told: the end of the hour only brings what the blood leaves)
    if (!ending) statements.push(insertMemory(env, sessionId, k.id, {
      source: 'game', about: npcId, eventType: 'kin_died', mood: 'sad', gameDay,
      importance: DEATH.near.includes(k.tie) ? DEATH.nearWeight : DEATH.kinWeight, note: `${TIE_WORDS[k.tie]} ${cause}`,
    }, now, npcId));
    if (done && !ending) {
      statements.push(insertMemory(env, sessionId, k.id, {
        source: 'game', about: d.by, eventType: 'done_to_me', mood: 'angry', gameDay, importance: 10,
        note: `${who.charAt(0).toUpperCase()}${who.slice(1)} killed ${TIE_OF[k.tie]}, ${noTags(dead.name)}.`,
      }, now, npcId));
    }
    if (k.tie !== 'sire' || !heavy.length) continue;
    heirs += 1;
    for (const row of heavy) {
      const m = toMemory(row);
      // (it keeps its source: what came out of a talk goes when talk memories go, also in the childe)
      statements.push(insertMemory(env, sessionId, k.id, {
        source: row.source, about: m.about, eventType: 'from_sire', mood: m.mood, gameDay,
        importance: Math.min(m.importance, DEATH.inheritWeight),
        note: cutAtWord(`Not my own memory. It came with the blood of my sire ${noTags(dead.name)}, who is gone: ${memoryText(m, nameOf)}`, DEATH.inheritNote),
      }, now, npcId, ending));
    }
  }
  for (const id of ending ? [] : d.knew) {
    if (!living.has(id) || id === d.by) continue;
    mourners += 1;
    statements.push(insertMemory(env, sessionId, id, {
      source: 'game', about: npcId, eventType: 'knew_died', mood: 'sad', gameDay, importance: DEATH.knewWeight, note: `One I knew well. ${cause}`,
    }, now, npcId));
  }

  // The one row that says how it went, with the count of what the dead one carried
  // (held: nothing is forgotten yet, and the row says so).
  const row = statements.length;
  const counted = '(SELECT COUNT(*) FROM memories WHERE session_id = ? AND npc_id = ?)';
  if (ending) {
    statements.push(env.DB.prepare(
      `UPDATE deaths SET forgot = ${counted}, heirs = ? WHERE session_id = ? AND npc_id = ? AND forgot = ${HELD}`,
    ).bind(sessionId, npcId, heirs, sessionId, npcId));
  } else {
    statements.push(env.DB.prepare(
      `INSERT INTO deaths (session_id, npc_id, name, game_day, how, killer, thing, age, kind, forgot, mourners, heirs, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${d.hold ? HELD : counted}, ?, ?, ?)
       ON CONFLICT(session_id, npc_id) DO NOTHING`,
    ).bind(sessionId, npcId, dead.name, gameDay, d.how, d.by, d.thing, d.age, dead.kind, ...(d.hold ? [] : [sessionId, npcId]), mourners, heirs, now));
  }
  const first = statements.length;
  if (!d.hold) {
    // Only for one whose death is final by now: a held one keeps everything, and one who was called
    // back while the end of the hour was on its way has no row at all.
    // (asked only at the end of a held death, where a raising may have come in between: a death told once and at
    // once needs no such look, and the look costs a row read for every row that goes)
    const isFinal = ending ? ` AND EXISTS (SELECT 1 FROM deaths WHERE session_id = ? AND npc_id = ? AND forgot != ${HELD})` : '';
    const again = ending ? [sessionId, npcId] : [];
    for (const [table, column] of OWN) {
      statements.push(env.DB.prepare(`DELETE FROM ${table} WHERE session_id = ? AND ${column} = ?${isFinal}`).bind(sessionId, npcId, ...again));
    }
    // (a prayer's echo hangs on the prayer, so it goes first)
    statements.push(
      env.DB.prepare(`DELETE FROM prayer_echoes WHERE session_id = ? AND prayer_id IN (SELECT id FROM prayers WHERE session_id = ? AND npc_id = ?)${isFinal}`)
        .bind(sessionId, sessionId, npcId, ...again),
      env.DB.prepare(`DELETE FROM prayers WHERE session_id = ? AND npc_id = ?${isFinal}`).bind(sessionId, npcId, ...again),
    );
  }
  statements.push(
    env.DB.prepare('INSERT INTO gone (session_id, npc_id, game_day, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(session_id, npc_id) DO NOTHING')
      .bind(sessionId, npcId, gameDay, now),
  );
  const results = await env.DB.batch(statements);
  if (!results[row].meta.changes) return json({ ok: true, new: false });
  if (d.hold) return json({ ok: true, new: true, held: true, forgot: 0, mourners, heirs: 0 });
  const forgot = results[first].meta.changes;
  if (ending) return json({ ok: true, new: false, ended: true, forgot, heirs });
  return json({ ok: true, new: true, forgot, mourners, heirs });
}

// ---------------------------------------------------------------------------
// POST /npc/raised   A god called back one whose death is still held.
// ---------------------------------------------------------------------------

export function validateRaisedRequest(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  if (!validateId(body.by) || body.by === body.npcId) return fail('bad by');
  // (the same ids, kin and friends as a death: how it went is read from the row here)
  const checked = validateDiedRequest({ ...body, how: 'unknown', hold: undefined, final: undefined, age: undefined, with: undefined });
  if (!checked.ok) return checked;
  const { sessionId, playerId, npcId, gameDay, by, kin, knew } = checked.value;
  return { ok: true, value: { sessionId, playerId, npcId, gameDay, by, kin, knew } };
}

export async function handleRaised(env, body, path) {
  const checked = validateRaisedRequest(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const d = checked.value;
  const { sessionId, playerId, npcId, gameDay } = d;

  const refused = await ownWorld(env, path, sessionId, playerId);
  if (refused) return refused;

  const others = [...new Set([...d.kin.map((k) => k.id), ...d.knew])];
  const [deadRows, deathRows, otherRows, before] = (await env.DB.batch([
    env.DB.prepare('SELECT npc_id, name FROM npcs WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare('SELECT how, killer, thing, age, forgot, created_at FROM deaths WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare(
      `SELECT n.npc_id, n.name, g.npc_id AS dead FROM npcs n LEFT JOIN gone g ON g.session_id = n.session_id AND g.npc_id = n.npc_id
       WHERE n.session_id = ? AND n.npc_id IN (${others.map(() => '?').join(', ') || "''"})`,
    ).bind(sessionId, ...others),
    // (has this one been called back before? Their own memories of it say so)
    env.DB.prepare("SELECT COUNT(*) AS n FROM memories WHERE session_id = ? AND npc_id = ? AND source = 'game' AND event_type = 'raised'").bind(sessionId, npcId),
  ])).map((r) => r.results);

  const dead = deadRows[0];
  if (!dead) return json({ error: 'npc_not_found' }, 404);
  const death = deathRows[0];
  if (!death) return json({ ok: true, new: false });   // (not dead here: nothing to take back)
  if (death.forgot !== HELD) return json({ error: 'too_late' }, 409);

  const names = { [npcId]: dead.name };
  if (death.killer && validateId(death.killer) && !others.includes(death.killer)) {
    const k = await env.DB.prepare('SELECT name FROM npcs WHERE session_id = ? AND npc_id = ?').bind(sessionId, death.killer).first();
    if (k) names[death.killer] = k.name;
  }
  for (const r of otherRows) names[r.npc_id] = r.name;
  const nameOf = namer({ playerId, names });
  const living = new Set(otherRows.filter((r) => !r.dead).map((r) => r.npc_id));
  const god = nameOf(d.by);
  const God = `${god.charAt(0).toUpperCase()}${god.slice(1)}`;
  const cause = causeWords({ how: death.how, age: death.age, thing: death.thing }, death.killer ? nameOf(death.killer) : '');
  const again = `Dead, and now alive again: ${god} called back the dead.`;
  const times = before[0] ? before[0].n : 0;
  const now = Date.now();
  const held = `EXISTS (SELECT 1 FROM deaths WHERE session_id = ? AND npc_id = ? AND forgot = ${HELD})`;

  const statements = [
    insertMemory(env, sessionId, npcId, {
      source: 'game', about: d.by, eventType: 'raised', mood: 'grateful', gameDay, importance: 10,
      note: `I was dead${times === 1 ? ', for the second time' : times > 1 ? ', and not for the first time' : ''}. ${cause} ${God} called me back from death, and I live again.`,
    }, now, npcId, true),
    // The whole village hears of it, also those who only saw them die.
    env.DB.prepare(
      `INSERT INTO happenings (session_id, kind, title, text, place, weight, far, game_day, created_at)
       SELECT ?, 'miracle', ?, ?, '', ?, 0, ?, ? WHERE ${held}`,
    ).bind(
      sessionId, `${noTags(dead.name)} walks again`.slice(0, NEWS_LIMITS.title),
      `${noTags(dead.name)} was dead and walks among the living again: ${god} called back the dead.`.slice(0, NEWS_LIMITS.text),
      NEWS_LIMITS.great, gameDay, now, sessionId, npcId,
    ),
  ];
  let told = 0;
  for (const k of d.kin) {
    if (!living.has(k.id)) continue;
    told += 1;
    statements.push(insertMemory(env, sessionId, k.id, {
      source: 'game', about: npcId, eventType: 'kin_raised', mood: 'grateful', gameDay,
      importance: DEATH.near.includes(k.tie) ? DEATH.nearWeight : DEATH.kinWeight, note: `${TIE_WORDS[k.tie]} ${again}`,
    }, now, npcId, true));
  }
  for (const id of d.knew) {
    if (!living.has(id)) continue;
    told += 1;
    statements.push(insertMemory(env, sessionId, id, {
      source: 'game', about: npcId, eventType: 'knew_raised', mood: 'grateful', gameDay, importance: DEATH.raisedKnewWeight, note: `One I knew well. ${again}`,
    }, now, npcId, true));
  }
  // The rage of the kin at the one who did it was written with the death (the same instant): the dead
  // one lives, so it is no longer the killing kind. What they saw and what was done stays remembered.
  if (death.killer) {
    statements.push(env.DB.prepare(
      `UPDATE memories SET mood = 'sad' WHERE session_id = ? AND about = ? AND source = 'game' AND event_type = 'done_to_me'
       AND mood = 'angry' AND importance >= 10 AND created_at = ?
       AND EXISTS (SELECT 1 FROM deaths WHERE session_id = ? AND npc_id = ? AND forgot = ${HELD})`,
    ).bind(sessionId, death.killer, death.created_at, sessionId, npcId));
  }
  statements.push(
    env.DB.prepare(`DELETE FROM gone WHERE session_id = ? AND npc_id = ? AND EXISTS (SELECT 1 FROM deaths WHERE session_id = ? AND npc_id = ? AND forgot = ${HELD})`)
      .bind(sessionId, npcId, sessionId, npcId),
    // (the stone that was raised over them comes down: evening.js)
    env.DB.prepare(`DELETE FROM stones WHERE session_id = ? AND npc_id = ? AND EXISTS (SELECT 1 FROM deaths WHERE session_id = ? AND npc_id = ? AND forgot = ${HELD})`)
      .bind(sessionId, npcId, sessionId, npcId),
    env.DB.prepare(`DELETE FROM deaths WHERE session_id = ? AND npc_id = ? AND forgot = ${HELD}`).bind(sessionId, npcId),
  );
  const results = await env.DB.batch(statements);
  if (!results[results.length - 1].meta.changes) return json({ ok: true, new: false });
  return json({ ok: true, new: true, told });
}

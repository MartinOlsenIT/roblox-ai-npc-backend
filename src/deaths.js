// Death (29 Dec 2026). People of the village grow old and die, are killed, or are
// taken by a god or by the night folk; the night folk themselves end by sun, stake,
// a god's hand or the hunters. The game decides every death and says so here, once.
//
//   POST /npc/died   { sessionId, playerId, npcId, gameDay, how, by?, with?, age?, kin?: [{ id, tie }], knew?: [id] }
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
// Everything comes from the game as keys and ids. The sentences are written here.
// "with" is the game's own name of a thing (an axe), never something a player typed.
// No AI is asked, so a death costs no money.

import { validateId, isInt, isPlainObject, cleanText, noTags, namer, memoryText } from './lib.js';
import { json, badRequest, toMemory } from './common.js';
import { cutAtWord } from './minds.js';
import { ownWorld } from './world-routes.js';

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
};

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
const insertMemory = (env, sessionId, npcId, m, now, deadId) => env.DB.prepare(
  `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
   SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM deaths WHERE session_id = ? AND npc_id = ?)`,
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
    env.DB.prepare('SELECT npc_id FROM deaths WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    // Who of those named is known here, and who of them is dead already.
    env.DB.prepare(
      `SELECT n.npc_id, n.name, g.npc_id AS dead FROM npcs n LEFT JOIN gone g ON g.session_id = n.session_id AND g.npc_id = n.npc_id
       WHERE n.session_id = ? AND n.npc_id IN (${marks || "''"})`,
    ).bind(sessionId, ...others),
    env.DB.prepare(
      `SELECT id, source, about, event_type, mood, importance, note, game_day FROM memories
       WHERE session_id = ? AND npc_id = ? AND importance >= ? ORDER BY importance DESC, id DESC LIMIT ?`,
    ).bind(sessionId, npcId, DEATH.inheritFrom, hasSire ? DEATH.inherit : 0),
  ])).map((r) => r.results);

  const dead = deadRows[0];
  if (!dead) return json({ error: 'npc_not_found' }, 404);
  if (already.length) return json({ ok: true, new: false });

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
    statements.push(insertMemory(env, sessionId, k.id, {
      source: 'game', about: npcId, eventType: 'kin_died', mood: 'sad', gameDay,
      importance: DEATH.near.includes(k.tie) ? DEATH.nearWeight : DEATH.kinWeight, note: `${TIE_WORDS[k.tie]} ${cause}`,
    }, now, npcId));
    if (done) {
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
      }, now, npcId));
    }
  }
  for (const id of d.knew) {
    if (!living.has(id) || id === d.by) continue;
    mourners += 1;
    statements.push(insertMemory(env, sessionId, id, {
      source: 'game', about: npcId, eventType: 'knew_died', mood: 'sad', gameDay, importance: DEATH.knewWeight, note: `One I knew well. ${cause}`,
    }, now, npcId));
  }

  // The one row that says how it went, with the count of what the dead one carried.
  const row = statements.length;
  statements.push(env.DB.prepare(
    `INSERT INTO deaths (session_id, npc_id, name, game_day, how, killer, thing, age, kind, forgot, mourners, heirs, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COUNT(*) FROM memories WHERE session_id = ? AND npc_id = ?), ?, ?, ?)
     ON CONFLICT(session_id, npc_id) DO NOTHING`,
  ).bind(sessionId, npcId, dead.name, gameDay, d.how, d.by, d.thing, d.age, dead.kind, sessionId, npcId, mourners, heirs, now));
  const first = statements.length;
  for (const [table, column] of OWN) {
    statements.push(env.DB.prepare(`DELETE FROM ${table} WHERE session_id = ? AND ${column} = ?`).bind(sessionId, npcId));
  }
  // (a prayer's echo hangs on the prayer, so it goes first)
  statements.push(
    env.DB.prepare('DELETE FROM prayer_echoes WHERE session_id = ? AND prayer_id IN (SELECT id FROM prayers WHERE session_id = ? AND npc_id = ?)').bind(sessionId, sessionId, npcId),
    env.DB.prepare('DELETE FROM prayers WHERE session_id = ? AND npc_id = ?').bind(sessionId, npcId),
    env.DB.prepare('INSERT INTO gone (session_id, npc_id, game_day, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(session_id, npc_id) DO NOTHING')
      .bind(sessionId, npcId, gameDay, now),
  );
  const results = await env.DB.batch(statements);
  if (!results[row].meta.changes) return json({ ok: true, new: false });
  const forgot = results[first].meta.changes;
  return json({ ok: true, new: true, forgot, mourners, heirs });
}

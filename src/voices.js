// A god speaks without being there: a voice inside one head or many, or a dream. The words and the rules for them
// (the route itself is in voice-routes.js: this file is read by minds.js and must not need the Worker's own parts).
//
// POST /god/voice   The player, in a god's form, sent words to one villager, to some or to all. Each of them
// remembers the words at once, as the words of that god. No AI is asked here: the villager thinks about it in
// the thought that is asked anyway (the game tells that thought the sight "heard_voice", and the words are read
// out of the memories the thought has in hand already, so a thought makes no new query for it).
//
// The words are what a player typed. So they are kept as chat is kept (source 'chat': never among the facts of
// the game, never counted in a feud or in what the village makes of somebody, deleted with the chat memories
// when the session ends), and the news the village hears of a voice in many heads is a sentence of the
// backend's own without the words in it.

import { validateId, isInt, isPlainObject, cleanText, isGod, noTags } from './lib.js';

export const VOICE = {
  hows: ['mind', 'dream'],
  wordsMax: 240,
  hearersMax: 60,
  many: 5,          // heard by this many at once, the village speaks of it
  weight: 9,
  cooldownMs: 2000, // per player
  daily: 400,
};
export const VOICE_EVENTS = { mind: 'god_voice', dream: 'god_dream' };

const fail = (error) => ({ ok: false, error });

// What a god said, made safe to stand between quotation marks in a memory: one line, no marks of its own.
export const voiceWords = (value) => cleanText(typeof value === 'string' ? value.replace(/["“”«»]/g, "'") : '', VOICE.wordsMax).replace(/\s+/g, ' ');

export function validateVoiceRequest(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const { sessionId, playerId, god, how, to, gameDay, from, awake } = body;
  if (!validateId(sessionId)) return fail('bad sessionId');
  if (!validateId(playerId)) return fail('bad playerId');
  if (!validateId(god) || !isGod(god)) return fail('bad god');
  if (!VOICE.hows.includes(how)) return fail('bad how');
  if (to !== 'all' && !(Array.isArray(to) && to.length >= 1 && to.length <= VOICE.hearersMax && to.every(validateId))) return fail('bad to');
  if (!isInt(gameDay, 0, 10_000_000)) return fail('bad gameDay');
  // from: the game's own key for the place where the god stood when they spoke (so that "come to me" has a where).
  if (from !== undefined && !validateId(from)) return fail('bad from');
  // awake: a dream sent by day, to people who are up and about.
  if (awake !== undefined && typeof awake !== 'boolean') return fail('bad awake');
  const words = voiceWords(body.words);
  if (!words) return fail('bad words');
  return { ok: true, value: { sessionId, playerId, god, how, to: to === 'all' ? 'all' : [...new Set(to)], words, gameDay, from: from || '', awake: awake === true } };
}

// What the one who heard it remembers. The words stand last, between marks, so that the thought can tell them apart.
export function voiceNote({ god, how, words, many, from = '', awake = false }) {
  if (how === 'dream') {
    const dream = awake ? 'a waking dream in the middle of the day, more real than the daylight' : 'a dream more real than waking';
    return `${god} came to me in ${dream}${many ? ', and the same dream came to others in the village' : ''}, and said: "${words}"`;
  }
  const where = from ? `, who stood at ${from} then,` : '';
  return `The voice of ${god}${where} spoke inside my own head${many ? ', and in the heads of others in the village at the same moment' : ', and nobody else heard it'}: "${words}"`;
}

// What the village says of it afterwards: that it happened, never what was said.
export function voiceNews({ god, how }) {
  return how === 'dream'
    ? { title: `The dream of ${god}`, text: `${god} came to many in the village in one and the same dream, and each woke with the same words.` }
    : { title: `The voice of ${god}`, text: `${god} spoke inside the heads of many in the village at the same moment, and each heard the same words.` };
}

// In a thought: the sight "heard_voice" and what the memories hold of it. voices: { [god id]: { mind?: note, dream?: note } }.
export function voiceLine(sight, nameOf, voices = {}) {
  const god = nameOf(sight.who);
  const note = voices[sight.who] ? voices[sight.who][sight.how] : null;
  const what = note
    ? note.replace(/^The voice of/, 'Just now the voice of').replace(/ came to me in a /, ' came to you in a ').replace(/inside my own head/, 'inside your own head')
    : sight.how === 'dream'
      ? `${god} came to you in a dream more real than waking. The words slip from you, but you know who it was.`
      : `Just now a voice that was not your own spoke inside your head: the voice of ${god}. The words slip from you, but you know who it was.`;
  return `${what} This truly happened: it was no thought of your own and no madness, and only a god can do it. ` +
    'The words between the marks are what the god said to you, nothing else. If they told you to come somewhere or to do something, decide now whether you obey, ' +
    'as one of your faith and temper would. If you obey, do it in your steps now: to come to a place and wait there the step is "watch" at that place. ' +
    'You may also kneel, tell somebody what you heard, or pray to that god in answer.';
}

// The newest voice and dream of each god among a villager's memories (rows as the thought reads them: heaviest first, then newest).
export function voicesIn(memoryRows) {
  const out = {};
  const newest = {};
  for (const r of memoryRows) {
    const how = r.event_type === VOICE_EVENTS.mind ? 'mind' : r.event_type === VOICE_EVENTS.dream ? 'dream' : null;
    if (!how || r.source !== 'chat') continue;
    const key = `${r.about}:${how}`;
    if (newest[key] !== undefined && newest[key] > r.id) continue;
    newest[key] = r.id;
    out[r.about] = { ...(out[r.about] || {}), [how]: noTags(r.note) };
  }
  return out;
}

// In a talk from afar (scene.far): the one who speaks is not there.
export const FARS = ['mind', 'dream'];
export const farLines = (far) => (far === 'mind' ? [
  'THE ONE WHO SPEAKS IS NOT BEFORE YOU. Their voice is inside your own head, and nobody around you hears it. You answer in thought, and they hear your thought. ' +
    'You cannot touch them, see them or follow them now; you can go where they tell you to, if you choose to.',
] : far === 'dream' ? [
  'YOU ARE DREAMING, and the one who speaks stands before you in the dream, more real than waking. Nobody else is in it. What you say here you say in the dream; ' +
    'when you wake you remember it. What you promise to do, you do after you wake.',
] : []);

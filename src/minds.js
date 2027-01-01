// The thinking of the villagers, as pure logic: no network, no database, so
// every rule here can be tested on its own (see test/minds.test.js).
//
// A villager thinks again and again while somebody plays. One thought gives:
//   - a mood and one inner sentence,
//   - up to three steps to do next (work, walk, talk to somebody, go home...),
//   - perhaps a prayer, if the villager itself wants to pray.
// The game walks the steps, then asks for the next thought. If the answer never
// comes, the game falls back on its own simple routine.

import { beliefLines } from './nights.js';
import {
  MOODS, WEATHERS, cleanText, validateId, isInt, isPlainObject, noTags, namer, memoryLine, toldLines, timeOfDay,
  isGuest, isGod, presenceOf, madeLines,
} from './lib.js';
import { GODS } from './world.js';
import { SKY_PRAYED, skyFaithLines, prayedName, loreOf } from './lore.js';
import { deedOf, deedLine, deedShakes, ownWords, POWER_WORDS } from './deeds.js';
import { VOICE, voiceLine } from './voices.js';
import { OWN_STEPS, WILLS, NOTHING, masterOf, foesNowLines, readOwn, ownLines, ownStep, willStep } from './own.js';
import { whimLines, moodLines } from './whims.js';

// ---------------------------------------------------------------------------
// Fixed lists. The AI and the game can only pick from these.
// ---------------------------------------------------------------------------

export const STEPS = ['stroll', 'work', 'rest', 'talk_to', 'watch', 'go_home', 'hide', 'kneel', 'flee', 'attack', 'act'];
// What a game from before the villagers had eyes does instead of the three last ones.
const OLD_STEP = { kneel: 'watch', flee: 'hide', attack: 'watch' };
// What one villager can do to another of their own accord (step "act"), for a game that says it can show it
// (scene.acts). Keys of DEEDS: everybody who sees it is told through the same door as any other deed.
// What may be done to a god who stands there: a gift, to win or keep their favour.
export const OFFERINGS = ['give', 'feed'];
export const ACTS = ['insult', 'mock', 'shove', 'threaten', 'spit_on', 'throw_at', 'help', 'give', 'feed', 'comfort', 'embrace', 'kiss'];
// What they do for the fun of it (the same step, "act"), for a game that can show it (scene.pastimes). Those with a second
// one in them need somebody close by who is not a god; the others are done for whoever stands there, or for nobody.
export const PASTIMES = ['sing', 'dance', 'tale', 'boast', 'wrestle', 'prank'];
export const PAIRED = ['wrestle', 'prank'];
// Asked for as an entry among the steps, a small model talked about the song and left the step out. So each answer has a
// question of its own for it, "pastime", that is always answered ("none" most times): here it is turned into the step.
// close: who is close by, for a bout with nobody named. Returns the steps with the pastime first.
export function withPastime(input, close = []) {
  const steps = Array.isArray(input.steps || input.then) ? input.steps || input.then : [];
  const deed = input.pastime;
  if (!PASTIMES.includes(deed) || steps.some((s) => isPlainObject(s) && s.do === 'act' && s.deed === deed)) return steps;
  const say = typeof input.pastime_words === 'string' ? input.pastime_words : '';
  const named = typeof input.pastime_with === 'string' && input.pastime_with !== '' ? input.pastime_with : 'nobody';
  const mate = PAIRED.includes(deed) && named === 'nobody' && close.length ? close[0] : named;
  // (the same words are not said again in a step after it, and nobody wrestles somebody and then goes over to dare them to it)
  const over = (s) => isPlainObject(s) && s.do === 'talk_to' && ((say !== '' && s.say === say) || (deed === 'wrestle' && s.with === mate));
  return [{ do: 'act', deed, with: mate, say }, ...steps.filter((s) => !over(s))];
}

export const PRAYER_KINDS = [
  'thanks', 'protection', 'healing', 'weather', 'food', 'love', 'courage', 'revenge', 'grief', 'a_sign',
];

// What the game may say has just happened. The game sends a key, never text of
// its own, so nothing a player typed can arrive here. "{who}" is filled in.
export const SIGHTS = {
  saw_feeding: 'You saw {who} drink blood from the throat of a living person.',
  saw_killing: 'You saw {who} kill somebody.',
  saw_power: 'You saw {who} do something no human can do.',
  found_body: 'You found {who} lying dead.',
  found_drained: 'You found {who} lying dead, white and without a drop of blood.',
  heard_scream: 'You heard a scream.',
  heard_cry: 'You heard {who} cry out for help, close by.',
  was_bitten: '{who} bit you and drank from you, and you live.',
  was_hurt: '{who} hurt you.',
  was_helped: '{who} helped you.',
  passed_by: '{who} walked past close to you.',
  greeted_unanswered: 'You called out to {who}, and they walked on without a word.',
  bumped_by: '{who} walked straight into you.',
  bumped_into: 'You walked straight into {who}.',
  someone_missing: '{who} has not been seen since last night.',
  sunset: 'The sun has gone down.',
  sunrise: 'The sun is coming up.',
  storm_broke: 'A storm broke over the valley.',
  lightning: 'Lightning struck close by.',
  blood_moon: 'The moon has turned red as blood.',
  saw_god: 'You saw a god with your own eyes: {who}.',
  sign_from_god: 'You were given a sign that can only have come from {who}.',
  feast: 'There is a feast in the longhouse.',
  // What somebody did, in full: who, what, to whom, by what means (deeds.js writes the words).
  saw_deed: '',
  was_done: '',
  // The weather turned: from what, to what, whether faster than weather turns by itself, and (who) the one
  // this villager saw do it. The game sees the turn itself: no power has to be known for it.
  sky_turned: '',
  // What the weather has done to the ground (how: one of LAND; gone: it is over).
  land_turned: '',
  // Ground a god's deed has marked for good (tip: the game's own line about what was done there; who: the god).
  hallowed_ground: '',
  // (29 Dec, Martin: "for kvar ting vi lager og har, så må vi vær sikker at aien kan legge merke til det") Anything the game has
  // that a villager walks past and sees: a wall going up, a wedding, a woman with child. { tip, who?, weight? }: tip is the game's
  // own fixed sentence for it (never anything a player typed), who is whoever it is about. It rides on the thought that is asked
  // anyway, so it costs no AI call. With a weight (1 to 8) it also stays as a memory of that weight.
  noticed: '',
  // A god spoke inside this one's head, or came in a dream (voices.js). { who: the god, how: mind | dream }. The words are not in
  // the sight: they are what a player typed, kept as a chat memory, and the thought reads them from there.
  heard_voice: '',
};
const noticedLine = (s, nameOf) => `You notice${s.who ? `, about ${nameOf(s.who)}` : ''}: "${s.tip}"`;
// How a dead body looks to the one who finds it (the game draws it the same way: its attribute BodyLooks).
export const BODY_LOOKS = {
  charred: 'The body is charred black, as by fire or lightning.',
  bloodied: 'The body is bloodied: cut or torn open.',
  battered: 'The body is broken, as by a heavy blow.',
  pale: 'The body is white and empty, as if every drop of blood had been drawn out of it.',
  frozen: 'The body is frozen stiff.',
  drowned: 'The body is wet and swollen: drowned.',
  unmarked: 'There is no mark on the body.',
};
const hallowedLine = (s) => `You are at ground that a god has marked for good. What is told of it: "${s.tip}". ` +
  'People hold such ground holy: nobody harms it, some leave a gift or pray there, some keep well away from it.';
const LAND = {
  flood: ['Water has risen over the low meadows by the river: the valley floods. Byres, boats and stores near the water are in danger.', 'The flood water has drawn back from the meadows, and left mud behind.'],
  puddles: ['The rain stands in pools on the paths and in the yards, and everything is mud.', 'The pools on the paths have dried up.'],
  deep_snow: ['The snow lies deep now, to the knee and more. Paths have to be dug, and the beasts must be seen to.', 'The deep snow has gone from the ground.'],
};
const isDeed = (s) => s.what === 'saw_deed' || s.what === 'was_done';

const SKY_WORDS = { clear: 'a clear sky', cloudy: 'heavy cloud', fog: 'fog', rain: 'rain', snow: 'snow', storm: 'storm' };
export function skyLine(s, nameOf) {
  const turn = `from ${SKY_WORDS[s.from]} to ${SKY_WORDS[s.to]}`;
  if (!s.sudden) return `The weather has turned, ${turn}.`;
  const how = `The weather turned all at once, ${turn}, far faster than weather turns by itself`;
  return s.who
    ? `${how}. You saw who did it: ${nameOf(s.who)}. The sky obeyed them before your eyes.`
    : `${how}. Nothing you know of does that. You did not see who or what made it so.`;
}
// A turn of the weather at somebody's will is a thing one may pray over, and it stays with those who saw who did it.
const skyShakes = (s) => (s.what === 'sky_turned' && s.sudden === true && Boolean(s.who)) || (s.what === 'land_turned' && s.how === 'flood' && !s.gone);
export function skyMemory(s, nameOf) {
  // (a thing noticed that the game gave a weight: it stays, as lightly or as heavily as the game says)
  if (s.what === 'noticed' && s.weight > 0) {
    return { about: s.who || 'village', eventType: 'saw_deed', mood: 'curious', importance: s.weight, note: `I saw it myself: ${s.tip}` };
  }
  if (s.what !== 'sky_turned' || !skyShakes(s)) return null;
  return {
    about: s.who,
    eventType: 'saw_deed',
    mood: s.to === 'storm' || s.to === 'snow' ? 'afraid' : 'curious',
    importance: 8,
    note: `I saw it myself: ${nameOf(s.who)} willed it, and the weather turned all at once from ${SKY_WORDS[s.from]} to ${SKY_WORDS[s.to]}.`,
  };
}

// Sights big enough that somebody may pray again though they prayed today.
const SHAKING = new Set([
  'saw_feeding', 'saw_killing', 'found_body', 'found_drained', 'was_bitten', 'saw_god', 'sign_from_god', 'lightning', 'heard_voice',
]);

// How a god may answer, and what the villager remembers of it.
export const ANSWERS = {
  granted: { faith: 2, event: 'prayer_answered', mood: 'grateful', note: '{asked}, and it was given to me.', thanked: '{asked}, and I felt that I was heard.' },
  sign: { faith: 1, event: 'prayer_answered', mood: 'curious', note: '{asked}, and I was given a sign.' },
  spoke: { faith: 2, event: 'prayer_answered', mood: 'loyal', note: '{asked}, and {god} spoke to me.' },
  punished: { faith: -1, event: 'punished_by_god', mood: 'afraid', note: '{asked}, and {god} was angry with me.' },
  // heard, and told no: they know that the god listens, and that it will not be given
  refused: { faith: 0, event: 'prayer_answered', mood: 'sad', note: '{asked}, and {god} let me know that it would not be given.', thanked: '{asked}, and {god} turned away from my thanks.' },
  dream: { faith: 1, event: 'prayer_answered', mood: 'curious', note: '{asked}, and {god} came to me in a dream.' },
};

// "thanks" is the one kind that asks for nothing, so it needs no answer either.
export const asksForSomething = (kind) => kind !== 'thanks';

const KIND_WORDS = {
  protection: 'protection', healing: 'healing', weather: 'better weather',
  food: 'food', love: 'love', courage: 'courage', revenge: 'revenge', grief: 'comfort in grief', a_sign: 'a sign',
};

export const MIND_LIMITS = {
  thoughtMax: 140,
  spokenMax: 160,
  verseMax: 240,           // a song or a tale (PASTIMES): the game takes up to 400
  quickMax: 80,            // a word in passing, what one says in a bump, what bursts out at a shock
  prayerMax: 200,
  stepsMax: 3,
  listMax: 16,             // places or people in one scene
  sightsMax: 5,
  nearSeconds: 45,         // a villager somebody can see thinks this often
  farSeconds: 180,         // and one nobody can see, this often
  npcCooldownMs: 8000,     // never faster than this, whatever happens
  freshMs: 15 * 60 * 1000, // an older thought is not "a little while ago" any more
  againMs: 10 * 60 * 1000, // who has spoken with the newcomer does not walk over to them again for this long
  maxPace: 4,              // how much slower thinking gets when money is short
  perPlayerDaily: 6000,    // thoughts per player per day
  globalDaily: 60000,      // thoughts per day, all players
  faithStart: 5,
  faithMax: 10,
  silenceFloor: 3,         // silence alone never breaks a habit completely
  gossipKept: 40,          // rumours one villager can carry
  toldKept: 20,            // what one villager remembers having told others
  gossipPlain: 3,          // weight of ordinary talk
};

// The name the AI sees instead of the player's Roblox id. (Not "the stranger":
// the game already has a character with that name.)
export const NEWCOMER = 'the_newcomer';

// ---------------------------------------------------------------------------
// Checking what the game sends
// ---------------------------------------------------------------------------

const fail = (error) => ({ ok: false, error });
const idList = (value) => Array.isArray(value) && value.length <= MIND_LIMITS.listMax && value.every(validateId);

export function validateThinkRequest(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const { sessionId, playerId, npcId, scene } = body;
  if (!validateId(sessionId)) return fail('bad sessionId');
  if (!validateId(playerId)) return fail('bad playerId');
  if (!validateId(npcId)) return fail('bad npcId');
  if (!isPlainObject(scene)) return fail('bad scene');
  if (!validateId(scene.place)) return fail('bad place');
  if (!idList(scene.places)) return fail('bad places');
  if (!idList(scene.people)) return fail('bad people');
  if (!isInt(scene.gameDay, 0, 10_000_000)) return fail('bad gameDay');
  if (!isInt(scene.hour, 0, 23)) return fail('bad hour');
  const weather = scene.weather === undefined ? 'clear' : scene.weather;
  if (!WEATHERS.includes(weather)) return fail('bad weather');
  if (scene.near !== undefined && typeof scene.near !== 'boolean') return fail('bad near');
  // Those one can see but does not go over to just now (the game decides: too soon, too many have been already).
  const sees = scene.sees === undefined ? [] : scene.sees;
  if (!idList(sees)) return fail('bad sees');

  const sights = scene.sights === undefined ? [] : scene.sights;
  if (!Array.isArray(sights) || sights.length > MIND_LIMITS.sightsMax) return fail('bad sights');
  const seen = [];
  for (const s of sights) {
    if (!isPlainObject(s) || typeof s.what !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(s.what)) return fail('bad sight');
    // A kind of sight this backend has no word for is left out, not refused: a newer game must not make the villagers fall silent.
    if (!Object.hasOwn(SIGHTS, s.what)) continue;
    if (s.who !== undefined && !validateId(s.who)) return fail('bad sight');
    if (s.what === 'heard_voice') {
      if (s.who && isGod(s.who) && VOICE.hows.includes(s.how)) seen.push({ what: s.what, who: s.who, how: s.how });
      continue;
    }
    if (s.what === 'noticed') {
      const tip = ownWords(s.tip, 160);
      if (tip) seen.push({ what: s.what, who: s.who || null, tip, weight: isInt(s.weight, 1, 8) ? s.weight : 0 });
      continue;
    }
    if (s.what === 'found_body' && Object.hasOwn(BODY_LOOKS, s.looks)) {
      seen.push({ what: s.what, who: s.who || null, looks: s.looks });
      continue;
    }
    if (s.what === 'sky_turned') {
      // A weather this backend has no word for is left out, not refused.
      if (WEATHERS.includes(s.from) && WEATHERS.includes(s.to) && s.from !== s.to) {
        seen.push({ what: s.what, who: s.who || null, from: s.from, to: s.to, sudden: s.sudden === true });
      }
      continue;
    }
    if (s.what === 'hallowed_ground') {
      const tip = ownWords(s.tip, 160);
      if (tip) seen.push({ what: s.what, who: s.who || null, tip });
      continue;
    }
    if (s.what === 'land_turned') {
      if (Object.hasOwn(LAND, s.how)) seen.push({ what: s.what, who: null, how: s.how, gone: s.gone === true });
      continue;
    }
    if (!isDeed(s)) {
      seen.push({ what: s.what, who: s.who || null });
      continue;
    }
    if (s.whom !== undefined && !validateId(s.whom)) return fail('bad sight');
    for (const key of ['deed', 'how', 'power']) if (s[key] !== undefined && !validateId(s[key])) return fail('bad sight');
    // "dear": the game knows that the one it was done to is this villager's kin or friend.
    if (s.dear !== undefined && typeof s.dear !== 'boolean') return fail('bad sight');
    // A deed or a power this backend has no words for is left out, not refused:
    // a newer game must not make the villagers fall silent.
    // "name", "tip": the game's own words for a power (looked up by its id, never typed by anybody); used only for a
    // power this backend has no words for. "ended": the one who did it made an end of it.
    const sight = { what: s.what, who: s.who || null, deed: s.deed, whom: s.what === 'was_done' ? null : s.whom || null, how: s.how || null, power: s.power || null, dear: s.what === 'saw_deed' && s.dear === true,
      name: ownWords(s.name, POWER_WORDS.name), tip: ownWords(s.tip, POWER_WORDS.tip), ended: s.ended === true };
    if (deedOf(sight)) seen.push(sight);
  }
  if (scene.eyes !== undefined && typeof scene.eyes !== 'boolean') return fail('bad eyes');
  if (scene.acts !== undefined && typeof scene.acts !== 'boolean') return fail('bad acts');
  if (scene.pastimes !== undefined && typeof scene.pastimes !== 'boolean') return fail('bad pastimes');
  if (scene.gathering !== undefined && typeof scene.gathering !== 'boolean') return fail('bad gathering');
  if (scene.gatherings !== undefined && typeof scene.gatherings !== 'boolean') return fail('bad gatherings');
  if (scene.feuds !== undefined && typeof scene.feuds !== 'boolean') return fail('bad feuds');
  // How far this villager believes in a god the game keeps the faith of (today only the sky god, in a sky world).
  if (scene.faith !== undefined && !isPlainObject(scene.faith)) return fail('bad faith');
  const skyFaith = scene.faith ? scene.faith[SKY_PRAYED.key] : undefined;
  if (skyFaith !== undefined && !isInt(skyFaith, 0, 100)) return fail('bad faith');
  // What they are and can do beyond a mortal, and the order they are under (own.js).
  const own = readOwn(scene, loreOf(sessionId));
  if (!own) return fail('bad own');

  return {
    ok: true,
    value: {
      sessionId, playerId, npcId,
      scene: {
        place: scene.place,
        places: [...new Set(scene.places)],
        people: [...new Set(scene.people)].filter((id) => id !== npcId),
        sees: [...new Set(sees)].filter((id) => id !== npcId && !scene.people.includes(id)),
        gameDay: scene.gameDay,
        hour: scene.hour,
        weather,
        near: scene.near === true,
        sights: seen,
        // A game whose villagers can kneel, run and strike, and cry out at once.
        eyes: scene.eyes === true,
        // A game whose villagers can do things to each other (step "act").
        acts: scene.acts === true,
        pastimes: scene.pastimes === true,
        // This villager stands in the gathering the backend has called (a burial, a feast, the thing).
        gathering: scene.gathering === true,
        // The game can bring the villagers together. Without this nothing is called: they would talk of a thing that never meets.
        gatherings: scene.gatherings === true,
        // A game whose villagers can kill each other with a weapon, and stand before the thing for it (feuds.js).
        feuds: scene.feuds === true,
        // 0 to 100, or null. Read only for a sky world (mind-routes.js): in any other it is as if it was never sent.
        skyFaith: skyFaith === undefined ? null : skyFaith,
        own,
      },
    },
  };
}

export function validateToldRequest(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const { sessionId, playerId, tellId, gameDay } = body;
  if (!validateId(sessionId)) return fail('bad sessionId');
  if (!validateId(playerId)) return fail('bad playerId');
  if (!isInt(tellId, 1, Number.MAX_SAFE_INTEGER)) return fail('bad tellId');
  if (!isInt(gameDay, 0, 10_000_000)) return fail('bad gameDay');
  // (who came upon them while they said it, and may have heard: an id, or nothing)
  if (body.caught !== undefined && !validateId(body.caught)) return fail('bad caught');
  return { ok: true, value: { sessionId, playerId, tellId, gameDay, caught: body.caught || null } };
}

export function validateAnswerRequest(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const { sessionId, playerId, prayerId, answer, gameDay } = body;
  if (!validateId(sessionId)) return fail('bad sessionId');
  if (!validateId(playerId)) return fail('bad playerId');
  if (!isInt(prayerId, 1, Number.MAX_SAFE_INTEGER)) return fail('bad prayerId');
  if (typeof answer !== 'string' || !Object.hasOwn(ANSWERS, answer)) return fail('bad answer');
  if (!isInt(gameDay, 0, 10_000_000)) return fail('bad gameDay');
  return { ok: true, value: { sessionId, playerId, prayerId, answer, gameDay } };
}

// ---------------------------------------------------------------------------
// What the villager is asked
// ---------------------------------------------------------------------------

export function faithWord(level) {
  if (level <= 1) return 'almost none';
  if (level <= 3) return 'thin';
  if (level <= 6) return 'as much as most people';
  if (level <= 8) return 'strong';
  return 'unshakable';
}

// May this villager pray now? Once per game day, and again if something
// shook them. The choice to do it is always the villager's own.
export function mayPray({ lastPrayerDay, gameDay, sights, shaken = false }) {
  if (lastPrayerDay === null || lastPrayerDay === undefined || lastPrayerDay !== gameDay) return true;
  return shaken || sights.some((s) => SHAKING.has(s.what) || (isDeed(s) && deedShakes(s)) || skyShakes(s));
}

// people: [{ id, name, job, temper }] for villagers close by. names: every villager
// in this world, also the absent and the dead, because most talk is about them.
// The player shows up only as "the newcomer", never as an id.
export function buildThinkContent({ scene, playerId, people, names = {}, memories, told = [], mind, faith, prayers, canPray, spokeLately = false, world = [], made = null, beliefs = [], voices = {}, skyFaith = null, mood = '', whim = '' }) {
  const nameOf = namer({ playerId, names: { ...names, ...Object.fromEntries(people.map((p) => [p.id, p.name])) } });
  const idFor = (id) => (id === playerId ? NEWCOMER : id);
  const inSight = scene.people.map((id) => {
    if (id === playerId) return `- ${NEWCOMER}: the newcomer`;
    if (isGuest(id)) return `- ${id}: ${presenceOf(id)}`;
    const p = people.find((x) => x.id === id);
    if (!p) return null;
    const about = [noTags(p.job), noTags(p.temper)].filter(Boolean).join(', ');
    return `- ${id}: ${noTags(p.name)}${about ? ` (${about})` : ''}`;
  }).filter(Boolean);
  // Whom there is something to say about, besides those who stand here.
  const talkedAbout = [...new Set([...memories.map((m) => m.about), ...scene.sights.flatMap((s) => [s.who, s.whom])])]
    .filter((id) => id === playerId || Object.hasOwn(names, id) || isGuest(id))
    .filter((id) => !scene.people.includes(id));

  const sees = (scene.sees || []).filter((id) => id === playerId || Object.hasOwn(names, id) || isGuest(id));
  // The one from outside who is here now: the newcomer, or a god, or an old man from the road.
  const visitor = guestIn(scene) || playerId;
  // (a god who raised this one is their lord and no wonder to them: own.js says how they stand to each other)
  const own = scene.own || NOTHING;
  const lordHere = own.under !== '' && visitor === own.under;
  const god = isGod(visitor) && !lordHere ? nameOf(visitor) : null;
  const them = visitor === playerId ? 'the newcomer' : nameOf(visitor);
  const seenLine = (s) => (isDeed(s) ? deedLine(s, nameOf) : s.what === 'sky_turned' ? skyLine(s, nameOf) : s.what === 'land_turned' ? LAND[s.how][s.gone ? 1 : 0] : s.what === 'hallowed_ground' ? hallowedLine(s) : s.what === 'noticed' ? noticedLine(s, nameOf) : s.what === 'heard_voice' ? voiceLine(s, nameOf, voices) : s.what === 'found_body' && s.looks ? `${SIGHTS.found_body.replace('{who}', () => (s.who ? nameOf(s.who) : 'someone'))} ${BODY_LOOKS[s.looks]}` : SIGHTS[s.what].replace('{who}', () => (s.who ? nameOf(s.who) : 'someone')));
  const lines = [
    `It is day ${scene.gameDay}, ${timeOfDay(scene.hour)}. The weather: ${scene.weather}.`,
    ...madeLines(made, scene.gameDay),
    `You are at: ${scene.place}.`,
    `Places you can go to: ${scene.places.join(', ') || '(none)'}`,
    'People close enough to talk to:',
    ...(inSight.length ? inSight : ['- (nobody)']),
    ...(sees.length ? ['In sight, but you do not go over to them now:', ...sees.map((id) => `- ${idFor(id)}: ${isGuest(id) ? presenceOf(id) : nameOf(id)}`)] : []),
    ...(talkedAbout.length ? [`Others you can speak about: ${talkedAbout.map((id) => `${idFor(id)} (${nameOf(id)})`).join(', ')}`] : []),
    '',
    'What just happened:',
    ...(scene.sights.length ? scene.sights.map((s) => `- ${seenLine(s)}`) : ['- (nothing out of the ordinary)']),
    '',
    ...world,
    'What you remember:',
    '<memories>',
    ...beliefLines(beliefs, nameOf),
    ...(memories.length ? memories.map((m) => memoryLine(m, nameOf)) : ['- (nothing yet)']),
    ...toldLines(told, nameOf),
    ...(mind ? [`- a little while ago I felt ${mind.mood} and thought: ${noTags(mind.thought)}`] : []),
    '</memories>',
    '',
  ];
  const trust = Object.keys(GODS).filter((g) => faith[g] !== undefined).map((g) => `${GODS[g]}: ${faithWord(faith[g])}`);
  if (trust.length) lines.push(`Your trust in the gods. ${trust.join('. ')}.`);
  lines.push(...skyFaithLines(skyFaith));
  lines.push(...ownLines(own, { nameOf }));
  // (a killing, a fire, a body: nobody thinks of riddles then)
  const grave = scene.gathering === true || scene.sights.some((s) => (isDeed(s) ? deedShakes(s) : SHAKING.has(s.what)));
  // (what they are up to toward their lord waits while they cannot go to them)
  const lord = masterOf(own);
  if (!(lord && !own.will.includes('seek_lord') && whim.includes(lord))) lines.push(...whimLines(whim, { grave }));
  for (const p of prayers.filter((x) => asksForSomething(x.kind))) {
    lines.push(`On day ${p.gameDay} you prayed to ${godName(p.god)} for ${KIND_WORDS[p.kind]}, and you have had no answer yet.`);
  }
  lines.push(
    canPray
      ? 'You may pray now, but only if you yourself truly want to. Most moments, people do not.'
      : 'You have prayed today. Do not pray again now.',
    'What you have already told somebody is old news to them.',
    // Without this, everybody who sees the newcomer walks over to them, every time.
    // Something was done right in front of them: nobody goes on as before.
    // The sky itself did what no sky does: that is not weather to them, it is a sign, and they answer to it.
    ...(scene.sights.some((s) => s.what === 'sky_turned' && s.sudden) && !scene.sights.some(isDeed) ? [
      'The weather turning like that comes first now. Nobody goes on as before under a sky that changes in a breath: by your own temper and ' +
      'faith you stare up, call out to those near you, kneel, give thanks, take fright, or ask yourself which god is near and what it means. ' +
      'Your thought, your steps and your words are about it.',
    ] : []),
    ...(scene.sights.some(isDeed) ? [
      'What you just saw comes first now. You do not go on with what you were doing as if nothing had happened: by your own ' +
      'temper, faith and courage you cry out, stare, kneel, run, go home and bar the door, go to help the one it was done to, ' +
      'tell somebody close by what you saw, or go at the one who did it. Your thought, your steps and your words are about it.',
      ...(scene.sights.filter(isDeed).length > 1
        ? ['The LAST thing in the list above is the newest: it is happening this moment, and it is what you answer to now. What came before it you carry with you, but it is over.']
        : []),
      ...deedTemper(scene.sights.filter(isDeed).at(-1), god),
    ] : []),
    // What they may do to each other of their own accord. Rare, and never without a reason of their own.
    ...(scene.acts && inSight.length ? [
      'You can also DO something to one who is close by (act, with a deed): insult, mock, shove, threaten, spit_on, throw_at; or help, give, feed, ' +
      'comfort, embrace, kiss. An act carries your words with it (say), so you lose nothing by doing instead of only talking: people here answer a ' +
      'wrong with their hands as often as with their mouths, and they hold their own close. When what you remember, what you feel for them, or what ' +
      'just happened gives YOU a real reason (a grudge, a debt, love, grief, drink, a wrong done to you or yours), an act is the natural step and ' +
      'talk alone is the weaker one. Without such a reason nobody does anything of the kind, and a kind deed is far more common than a shameful one. ' +
      'Everybody who sees it will remember it, and the one it is done to most of all.',
    ] : []),
    // What they do for the fun of it. Without this they only work, walk and worry.
    ...(scene.pastimes ? [
      'Life here is not all toil and dread, and people make their own fun. In a free moment you can also sing, dance, tell a tale (tale) or boast, for whoever stands near, ' +
      'or wrestle for sport with somebody close by, or play a harmless trick on them (prank). It goes in "pastime" and comes before your other steps; "pastime_words" is a line of the song, how the tale begins, the boast itself, the dare. ' +
      'To dare somebody to a bout is to wrestle them: "pastime" is "wrestle", and you do not go over only to talk of it. Most moments it is "none". ' +
      'Make it your own, odd and particular, and never the same twice. Not when somebody grieves or danger is near.',
    ] : []),
    // Their lord, close by.
    ...(lordHere ? [
      `${nameOf(own.under)}, your lord, is close by. You neither gape nor fall on your knees: you know each other.` +
      (own.will.includes('seek_lord') ? ' If there is something you want to say to them, the step is "seek_lord".' : ' You have had their ear a moment ago: you leave them be for now.'),
    ] : []),
    // A god among them, in plain sight.
    ...(god ? [
      `${god} is here among you, in plain sight. Nobody goes on as if nothing were there when a god walks in the village. What you do is for ` +
      'your own faith, temper and courage to decide, and people are not alike: the proud, the gruff and the bitter stay on their feet and ' +
      'look (watch); the frightened keep well away, go home and bar the door, or run (flee); one with something on their heart goes over ' +
      '(talk_to, when you may); only the pious and those who hold this god dearest go down on their knees (kneel). Do what YOUR temper does, ' +
      'not what a crowd would. Your thought is about this now, unless something worse is at hand. ' +
      'Your hail is what you would call out if the god came close by you.',
    ] : []),
    ...(scene.people.includes(visitor) && !god && !lordHere ? [
      `${visitor === playerId ? 'The newcomer' : 'The old man'} is close by. A word in passing (hail) is enough most times. Walk over and talk to them (talk_to) ` +
      'only when you have something real to say to them, and not again when you just have.',
    ] : []),
    ...(sees.includes(visitor) && !lordHere ? [
      // So that what they think fits what they are let to do.
      ...(spokeLately ? [`You spoke with ${them} a short while ago. You have said your piece: you do not plan to go over again now.`] : []),
      ...(god ? ['You do not go over to the god now: others are before you. You can still watch, kneel, call out, or get away.'] : ['A word in passing (hail) is all you have for the newcomer now.']),
    ] : []),
    // (last, where it is not lost among the rest. One with a lord has greater things to do for fun, and something seen just now comes first)
    ...(scene.pastimes && !own.under && !scene.sights.some(isDeed) ? moodLines(mood, { grave }) : []),
    ...foesNowLines(own),
    '',
    'Decide with the npc_think tool what you do for the next little while.',
  );
  return lines.join('\n');
}

// The one from outside who stands in this scene as something else than the newcomer, or null.
export function guestIn(scene) {
  return [...scene.people, ...(scene.sees || [])].find(isGuest) || null;
}

export function npcThinkTool() {
  const text = (description) => ({ type: 'string', description });
  return {
    name: 'npc_think',
    description: 'Think for yourself: how you feel, what you do next, and whether you pray.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        thought: text('One short sentence you think but do not say. Under 120 characters.'),
        mood: { type: 'string', enum: MOODS },
        pastime: { type: 'string', enum: ['none', ...PASTIMES], description: 'Something you do now for the fun of it, before your other steps, only when you are told that you can. "none" most times.' },
        pastime_with: text('For wrestle and prank: the id of the one close by you do it with. Otherwise "nobody".'),
        pastime_words: text('What you sing, tell, boast or call out as you do it, under 140 characters. "" when pastime is "none".'),
        steps: {
          type: 'array',
          description: 'One to three things you do now, in order.',
          items: {
            type: 'object',
            properties: {
              do: {
                type: 'string',
                enum: [...STEPS, ...WILLS],
                description: 'watch: stand and look. talk_to: go over and speak. kneel: go down on your knees where you stand. ' +
                  'flee: run from what frightens you. attack: go at somebody with fists or whatever is at hand, only when rage or duty is stronger than your fear; most people never do (it kills nobody, unless you are told that your hatred of that one is the killing kind). ' +
                  'act: do the deed you name in "deed" to the one you name in "with", only when you are told you can. ' +
                  'seek_lord, power, strike, contest: only for one who is told that they can, as it is said there.',
              },
              at: text('One of the places you can go to, or "here".'),
              with: text('For talk_to: the id of one person close enough to talk to. For attack: the id of the one you go at. For act: the id of the one close by you do it to. For power, strike and contest: as you are told. Otherwise "nobody".'),
              say: text('Words you speak aloud, one short sentence under 140 characters, or "" for silence.'),
              reply: text('For talk_to with a villager: what they answer, in their own manner, under 140 characters. Otherwise "".'),
              about: text('For talk_to: the id of the person your words are about, or "nobody".'),
              deed: { type: 'string', enum: ['none', ...ACTS], description: 'For act: what you do. Otherwise "none".' },
              power: text('For power: the id of one of your own powers. Otherwise "none".'),
            },
            required: ['do', 'at', 'with', 'say', 'reply', 'about', 'deed', 'power'],
            additionalProperties: false,
          },
        },
        pray_to: { type: 'string', enum: ['nobody', ...Object.keys(GODS)] },
        pray_for: { type: 'string', enum: ['nothing', ...PRAYER_KINDS] },
        prayer: text('The words of your prayer, in your own voice, under 180 characters, or "" if you do not pray.'),
        hail: text('A few words you call out if the newcomer, or whoever else walks among you, comes close by you: a greeting, a warning, a grumble, as you feel now. Under 60 characters, or "" if you would say nothing.'),
        gasp: text('Kept for the NEXT shock, which has not happened and which you cannot know: what bursts out of you, aloud, when something is suddenly done right in front of you (it may be a killing, a wonder or an outrage, so it must fit any of them). A cry, an oath, a plea, in your own manner. No person\'s name, and nothing about what has already happened. Under 50 characters.'),
        if_i_bump: text('What you say if you walk into somebody by mistake. Under 60 characters.'),
        if_bumped: text('What you say if somebody walks into you. Under 60 characters.'),
      },
      required: ['thought', 'mood', 'pastime', 'pastime_with', 'pastime_words', 'steps', 'pray_to', 'pray_for', 'prayer', 'hail', 'gasp', 'if_i_bump', 'if_bumped'],
      additionalProperties: false,
    },
  };
}

// What a deed does to those who see it, by its kind: fear before awe when somebody is hurt, anger at an outrage.
// Without it everybody kneels at everything a god does, the proud too, and nobody ever runs or strikes back.
function deedTemper(sight, god) {
  const deed = sight ? deedOf(sight) : null;
  if (!deed) return [];
  // It was done to their wife, their son, their friend: that is another thing than seeing it done to somebody.
  if (sight.dear && deed.kind === 'horror') {
    return [
      'It was done to one of YOUR OWN. You do not run and you do not kneel. Grief and rage come before fear: you go to the one who lies there, or you ' +
      `go at the one who did it (attack)${god ? ', a god or not, though it is hopeless' : ''}, or you stand struck dumb. ` +
      'Nothing else is in your head, and you will not forget who did it.',
    ];
  }
  if (sight.dear && deed.kind === 'outrage') {
    // A shove is answered with a shove, not with fists: blows are for blows and worse.
    const grave = deed.weight >= 7;
    return [
      'It was done to one of YOUR OWN, and so it was done to you. You do not only scold: you step between, and you pay it back with your hands ' +
      (grave
        ? '(attack the one who did it; the mild threaten or shove them, with act), '
        : '(act, with the deed shove or threaten, at the one who did it: that is the measure for a thing like this, and blows would be too much), ') +
      'or you go to your own and see to them (act, with the deed comfort). One with no tie to them may stand and mutter. You can not.',
    ];
  }
  if (sight.dear && deed.kind === 'kindness') {
    return ['It was a kindness to one of your own, and you take it as one to yourself: you are glad of it, and you will remember who did it.'];
  }
  if (deed.kind === 'horror') {
    return [
      'Somebody was just killed or badly hurt before your eyes. Fear comes before awe: most people get away from it (flee, or go_home and bar the door), ' +
      'and the timid always do. The bold and the proud stand and stare. One who loved the one it was done to (kin, a friend, a mate) may in grief and rage ' +
      `go at the one who did it (attack)${god ? ', a god or not, though it is hopeless' : ''}, or go to the one who lies there. Nobody kneels in thanks for a killing unless they hated the dead.`,
    ];
  }
  if (deed.kind === 'outrage') {
    const grave = deed.weight >= 7;
    return [
      'It was a shameful thing to do. If it was done to you, or to one of yours, you are furious and you show it: you shout at the one who did it, ' +
      (grave
        ? 'and the hot-tempered or the proud go at them (attack). '
        : 'and the hot-tempered or the proud pay it back in kind (act, with the deed shove, threaten or spit_on; blows would be too much for a thing like this). ') +
      'Others stare, mutter, step between, or turn away in disgust. Nobody shrugs it off.',
    ];
  }
  if (deed.kind === 'wonder') {
    return ['It was a wonder, and a wonder frightens as much as it gladdens: some stare open-mouthed, some back away or run, some laugh or weep, and only the pious kneel.'];
  }
  return [];
}

const namesNobody = (words, names) => {
  const low = words.toLowerCase();
  return names.some((n) => typeof n === 'string' && n.length > 2 && new RegExp(`(^|[^a-zæøå])${n.toLowerCase().replace(/[^a-zæøåéðþö]/g, '')}([^a-zæøå]|$)`).test(low)) ? '' : words;
};

// ---------------------------------------------------------------------------
// Checking what the AI answers
// ---------------------------------------------------------------------------

// Cuts at the last whole word that fits, so nothing ends in the middle of one.
export function cutAtWord(value, max) {
  const text = cleanText(value, 100000).replace(/\*[^*]*\*/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const head = text.slice(0, max - 3);
  const space = head.lastIndexOf(' ');
  return (space > max / 2 ? head.slice(0, space) : head) + '...';
}

// Words said aloud: never an id, always a name.
const spoken = (text, max = MIND_LIMITS.spokenMax) => cutAtWord(
  typeof text === 'string' ? text.replace(/\bvillager_/g, '').replace(/\bthe_newcomer\b/g, 'the newcomer') : '', max,
);

// What is sung or told is longer than a remark, and it ends where a line ends: a song that breaks off in the middle is no song.
const wholeVerse = (text) => {
  const all = spoken(text, 1000);
  if (all.length <= MIND_LIMITS.verseMax) return all;
  const head = all.slice(0, MIND_LIMITS.verseMax);
  const end = Math.max(...['.', '!', '?', ';', ','].map((c) => head.lastIndexOf(c)));
  return end > 40 ? head.slice(0, end + 1).replace(/[,;]$/, '.') : spoken(text);
};

// What somebody does because of a talk, beyond what one does of a day (errands.js says when).
export const TALK_STEPS = ['follow', 'wait', 'lead', 'fetch', 'cry_out', 'kill'];

// The steps of a plan, made safe: only places, people and deeds that are really there.
// "talk" is set when the plan comes out of a talk: {who: the one spoken with}. Then one may also follow them, wait for
// them, lead them or fetch somebody, and carry word to a villager who is not close by (the game walks them there).
// own, lord: what the one who answers has of their own, and whether the one they speak with is their lord (own.js).
export function cleanSteps(rawSteps, { scene, playerId, listeners, known = listeners, talk = null, own = NOTHING, lord = false }) {
  // (now and then the AI writes a name where an id belongs: "Gorm" is villager_Gorm when there is one)
  const byName = (id) => (known.includes(id) || !/^[A-Za-z]{2,40}$/.test(id) ? id : known.find((k) => k.toLowerCase() === `villager_${id.toLowerCase()}`) || id);
  const real = (id) => (typeof id !== 'string' ? id : /^the[ _]newcomer$/i.test(id) ? playerId : byName(id));
  // (which step fell away, in keys only: so that a live trial shows why a thought or a word led to nothing)
  const dropped = (raw) => console.log(`step dropped: ${[raw.do, raw.with, raw.deed].map((v) => (typeof v === 'string' && /^[A-Za-z0-9_' -]{1,40}$/.test(v) ? v : '?')).join(' / ')}`);
  const steps = [];

  for (const raw of Array.isArray(rawSteps) ? rawSteps : []) {
    if (steps.length >= MIND_LIMITS.stepsMax) break;
    if (!isPlainObject(raw)) continue;
    const at = scene.places.includes(raw.at) ? raw.at : null;
    const say = spoken(raw.say);
    const partner = real(raw.with);
    if (talk && OWN_STEPS.includes(raw.do)) {
      if (steps.some((s) => s.do === raw.do)) continue;
      const step = ownStep(raw, { own, lord, who: talk.who, known, at, partner, playerId, plain: { at: null, with: talk.who, say, reply: '', about: null } });
      if (step) steps.push(step);
      // (which step fell away, in keys only: so that a live trial shows why a command led to nothing)
      else console.log(`own step dropped: ${[raw.do, raw.with, raw.power, raw.at].map((v) => (typeof v === 'string' && /^[A-Za-z0-9_' -]{1,40}$/.test(v) ? v : '?')).join(' / ')}${lord ? ' (lord)' : ''}`);
      continue;
    }
    if (talk && TALK_STEPS.includes(raw.do)) {
      const plain = { at: null, with: talk.who, say, reply: '', about: null };
      // (one of each is enough: nobody follows twice)
      if (steps.some((s) => s.do === raw.do)) continue;
      if (raw.do === 'follow') steps.push({ do: 'follow', ...plain });
      else if (raw.do === 'wait') steps.push({ do: 'wait', ...plain, at });
      else if (raw.do === 'lead' && at) steps.push({ do: 'lead', ...plain, at });
      else if (raw.do === 'fetch' && known.includes(partner) && partner !== talk.who) steps.push({ do: 'fetch', ...plain, with: partner });
      // (a cry for help: only where the game can carry it, and it is about the one spoken with)
      else if (raw.do === 'cry_out' && scene.cries && !scene.bound) steps.push({ do: 'cry_out', ...plain });
      // (a killing: only one whose mind a power holds, as the game has said, and only a living villager; never the one who binds them)
      else if (raw.do === 'kill' && scene.bound && known.includes(partner) && partner !== talk.who) steps.push({ do: 'kill', ...plain, with: partner });
      continue;
    }
    // What one with a lord or a power does unasked, in a thought.
    if (!talk && WILLS.includes(raw.do)) {
      if (steps.some((s) => s.do === raw.do)) continue;
      const about = real(raw.about);
      const step = willStep(raw, { own, known, at, partner, say, about: about !== own.under && (about === playerId || known.includes(about)) ? about : null });
      if (step) steps.push(step);
      else if (own.will.length) console.log(`own will dropped: ${[raw.do, raw.with, raw.power].map((v) => (typeof v === 'string' && /^[A-Za-z0-9_' -]{1,40}$/.test(v) ? v : '?')).join(' / ')}`);
      continue;
    }
    if (!STEPS.includes(raw.do)) continue;
    // In a talk one already stands and speaks with them: standing on, or speaking to them again, is no step.
    if (talk && (raw.do === 'watch' || (raw.do === 'stroll' && !at) || (raw.do === 'talk_to' && partner === talk.who))) continue;
    let act = scene.eyes || !Object.hasOwn(OLD_STEP, raw.do) ? raw.do : OLD_STEP[raw.do];

    if (act === 'attack') {
      // Going at somebody needs somebody who is really there, near or in sight. Never at oneself.
      const there = scene.people.includes(partner) || (scene.sees || []).includes(partner);
      if (there && (listeners.includes(partner) || known.includes(partner) || partner === playerId || isGuest(partner))) {
        steps.push({ do: 'attack', at: null, with: partner, say, reply: '', about: null });
        continue;
      }
      if (talk) continue;
      act = 'watch';
    }
    if (act === 'act') {
      // A deed needs one who is close by (a villager, or the newcomer; never a god, never oneself) and a deed from the list.
      // (a god may be brought a gift, and nothing else is done to one)
      const offering = isGod(partner) && OFFERINGS.includes(raw.deed);
      const close = scene.acts && scene.people.includes(partner) && (listeners.includes(partner) || partner === playerId || offering);
      if (scene.pastimes && PASTIMES.includes(raw.deed)) {
        // (for the fun of it: with somebody for the two that need one, else for whoever stands there)
        const mate = scene.people.includes(partner) && (listeners.includes(partner) || partner === playerId) ? partner : null;
        if (mate || !PAIRED.includes(raw.deed)) steps.push({ do: 'act', at: null, with: mate, say: wholeVerse(raw.say), reply: '', about: null, deed: raw.deed });
        else dropped(raw);
        continue;
      }
      if (close && ACTS.includes(raw.deed)) {
        steps.push({ do: 'act', at: null, with: partner, say, reply: '', about: null, deed: raw.deed });
        continue;
      }
      if (talk) continue;
      act = 'watch';
    }
    if (act !== 'talk_to') {
      // Standing and looking twice on end is once.
      const last = steps.at(-1);
      if (act === 'watch' && last && last.do === 'watch' && last.at === at) continue;
      steps.push({ do: act, at: act === 'kneel' || act === 'flee' ? null : at, with: null, say, reply: '', about: null });
      continue;
    }
    // Talking needs somebody who is really there, and something to say.
    // They wanted to go over to somebody they are not to go over to now: they stand and look.
    if ((scene.sees || []).includes(partner)) {
      if (!steps.some((s) => s.do === 'watch')) steps.push({ do: 'watch', at: null, with: null, say: '', reply: '', about: null });
      continue;
    }
    const villager = listeners.includes(partner) || (talk !== null && known.includes(partner) && partner !== talk.who);
    if ((!scene.people.includes(partner) && !(talk && villager)) || say === '' || (!villager && partner !== playerId && !isGuest(partner))) {
      dropped(raw);
      continue;
    }
    const about = real(raw.about);
    steps.push({
      do: 'talk_to',
      at: null,
      with: partner,
      say,
      // Nobody but the player decides what the player answers.
      reply: villager ? spoken(raw.reply) : '',
      about: about !== partner && (about === playerId || known.includes(about) || isGuest(about)) ? about : null,
    });
  }
  return steps;
}

// The AI writes "the_newcomer"; the game gets the real id back. "listeners" are
// the villagers close by, "known" every villager one can speak about.
export function sanitizeThought(input, { scene, playerId, listeners, known = listeners, canPray, names = [], skyFaith = null }) {
  if (!isPlainObject(input)) return null;
  const close = scene.people.filter((id) => listeners.includes(id));
  const steps = cleanSteps(scene.pastimes ? withPastime(input, close) : input.steps, { scene, playerId, listeners, known, own: scene.own || NOTHING });
  if (steps.length === 0) steps.push({ do: 'stroll', at: null, with: null, say: '', reply: '', about: null });

  let prayer = null;
  const words = cutAtWord(input.prayer, MIND_LIMITS.prayerMax);
  // (the sky god is prayed to only by one who believes: skyFaith is null in every world but a sky world)
  const believes = input.pray_to === SKY_PRAYED.key && Number.isInteger(skyFaith) && skyFaith >= SKY_PRAYED.from;
  if (canPray && (Object.hasOwn(GODS, input.pray_to) || believes) && PRAYER_KINDS.includes(input.pray_for) && words !== '') {
    prayer = { god: input.pray_to, kind: input.pray_for, words };
  }

  return {
    thought: cutAtWord(input.thought, MIND_LIMITS.thoughtMax),
    mood: MOODS.includes(input.mood) ? input.mood : 'calm',
    steps,
    prayer,
    // Said at once by the game when the moment comes, with no new call to the AI.
    hail: spoken(input.hail, MIND_LIMITS.quickMax),
    // It is said at the next shock, whatever that is: a cry with a villager's name in it would be about the wrong thing.
    gasp: namesNobody(spoken(input.gasp, MIND_LIMITS.quickMax), names),
    ifIBump: spoken(input.if_i_bump, MIND_LIMITS.quickMax),
    ifBumped: spoken(input.if_bumped, MIND_LIMITS.quickMax),
  };
}

// ---------------------------------------------------------------------------
// Gossip. A rumour weighs less each time it is passed on, so it dies out by
// itself: an eyewitness is a 9, the first listener a 7, then 5, 3 and 1.
// ---------------------------------------------------------------------------

export function gossipWeight(about, speakerMemories) {
  if (about === null) return MIND_LIMITS.gossipPlain;
  const known = speakerMemories.filter((m) => m.about === about).map((m) => m.importance);
  if (known.length === 0) return MIND_LIMITS.gossipPlain;
  return Math.max(1, Math.min(8, Math.max(...known) - 2));
}

// ---------------------------------------------------------------------------
// Prayers
// ---------------------------------------------------------------------------

// A god's name in a sentence about a prayer: one of the ordinary list, or the one only a sky world can pray to.
export const godName = (key) => (Object.hasOwn(GODS, key) ? GODS[key] : prayedName(key));
export const isPrayedTo = (key) => godName(key) !== undefined;

const asked = ({ god, kind }) => (asksForSomething(kind) ? `I prayed to ${godName(god)} for ${KIND_WORDS[kind]}` : `I gave thanks to ${godName(god)}`);

export function answerNote(answer, { god, kind }) {
  const { note, thanked } = ANSWERS[answer];
  return (asksForSomething(kind) ? note : thanked || note).replace('{asked}', asked({ god, kind })).replaceAll('{god}', godName(god));
}

export function silenceNote({ god, kind }) {
  return `${asked({ god, kind })}, and heard nothing.`;
}

export const clampFaith = (level) => Math.max(0, Math.min(MIND_LIMITS.faithMax, level));

// ---------------------------------------------------------------------------
// Money. Claude says how much text each call used, so the backend knows what
// it has really spent, instead of guessing from a number of calls.
// ---------------------------------------------------------------------------

// Dollars per million tokens is the same number as millionths of a dollar per
// token. These are the prices of the model named in wrangler.jsonc, for prompts
// below 100,000 tokens. If the model is changed, change these too.
export const PRICES = { input: 0.10, cacheWrite: 0.125, cacheRead: 0.01, output: 0.50 };

export function costMicroUsd(usage, prices = PRICES) {
  if (!isPlainObject(usage)) return 0;
  const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  return Math.ceil(
    n(usage.input_tokens) * prices.input +
    n(usage.cache_creation_input_tokens) * prices.cacheWrite +
    n(usage.cache_read_input_tokens) * prices.cacheRead +
    n(usage.output_tokens) * prices.output,
  );
}

// How fast may the villagers think right now?
//   - Thinking may use 85 % of the month's money. The rest is kept so that
//     talking to a villager always works.
//   - Spending may run ahead of the calendar by a fifth of the budget. After
//     that, every villager waits a little longer between thoughts (at most four
//     times as long), so the village grows quieter instead of going dead.
export function budgetPace({ spentMicro, budgetUsd, dayOfMonth, daysInMonth }) {
  const forThinking = budgetUsd * 1e6 * 0.85;
  if (!(forThinking > 0) || spentMicro >= forThinking) return { ok: false, pace: MIND_LIMITS.maxPace };
  const share = Math.min(1, dayOfMonth / daysInMonth + 0.2);
  const planned = forThinking * share;
  if (spentMicro <= planned || planned >= forThinking) return { ok: true, pace: 1 };
  const over = (spentMicro - planned) / (forThinking - planned);
  return { ok: true, pace: Math.min(MIND_LIMITS.maxPace, 1 + over * (MIND_LIMITS.maxPace - 1)) };
}

// One player who has had villagers thinking for many hours today slows down
// before anybody else does, so an idle account cannot eat everybody's share.
export function playerPace(thoughtsToday) {
  if (thoughtsToday > 4000) return 4;
  return thoughtsToday > 2000 ? 2 : 1;
}

export function nextThinkIn(near, pace) {
  return Math.round((near ? MIND_LIMITS.nearSeconds : MIND_LIMITS.farSeconds) * pace);
}

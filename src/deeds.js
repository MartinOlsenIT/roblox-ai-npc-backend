// What somebody can be seen to do. The villagers have eyes: whatever the
// player, a god or another villager does in front of them, the game names it
// with a key from this list, with who did it and to whom. Everybody who saw it
// thinks about it at once and remembers it; the one it was done to most of all.
//
// The game sends keys, never text of its own, so nothing a player typed can
// arrive here. A key this file does not know is left out, not refused: a newer
// game must not make the villagers fall silent.
//
// did:    what was done, in the past tense. "{whom}" is the one it was done to.
// kind:   how it strikes those who see it (the game picks the body's first
//         reaction from this: run, kneel, stare, shout).
// weight: 1 to 10, how long it is remembered and how far it is told.

import { POWERS, UNSEEN } from './powers.js';

export const DEED_KINDS = ['horror', 'wonder', 'outrage', 'kindness', 'odd'];

export const DEEDS = {
  // violence
  kill: { did: 'killed {whom}', kind: 'horror', weight: 10 },
  strike: { did: 'struck {whom}', kind: 'outrage', weight: 7 },
  beat: { did: 'beat {whom} to the ground', kind: 'horror', weight: 8 },
  shove: { did: 'shoved {whom} aside', kind: 'outrage', weight: 4 },
  grab: { did: 'seized {whom} and held on', kind: 'outrage', weight: 6 },
  carry_off: { did: 'carried {whom} off', kind: 'horror', weight: 8 },
  threaten: { did: 'threatened {whom}', kind: 'outrage', weight: 6 },
  draw_weapon: { did: 'drew a weapon on {whom}', kind: 'horror', weight: 7 },
  fight: { did: 'fought with {whom}', kind: 'horror', weight: 7 },
  feed_on: { did: 'drank blood from the throat of {whom}', kind: 'horror', weight: 10 },
  // shame
  insult: { did: 'shamed {whom} with ugly words', kind: 'outrage', weight: 5 },
  mock: { did: 'made a fool of {whom} in front of everybody', kind: 'outrage', weight: 5 },
  spit_on: { did: 'spat on {whom}', kind: 'outrage', weight: 6 },
  piss_on: { did: 'pissed on {whom}', kind: 'outrage', weight: 8 },
  throw_at: { did: 'threw something at {whom}', kind: 'outrage', weight: 5 },
  // what is theirs
  steal: { did: 'stole from {whom}', kind: 'outrage', weight: 6 },
  smash: { did: 'smashed what belonged to {whom}', kind: 'outrage', weight: 6 },
  set_fire: { did: 'set fire to a house', kind: 'horror', weight: 9 },
  kill_beast: { did: 'killed a beast that belonged to {whom}', kind: 'outrage', weight: 6 },
  break_in: { did: 'broke into the house of {whom}', kind: 'outrage', weight: 6 },
  // kindness
  help: { did: 'helped {whom}', kind: 'kindness', weight: 5 },
  give: { did: 'gave {whom} a gift', kind: 'kindness', weight: 5 },
  feed: { did: 'gave {whom} food', kind: 'kindness', weight: 4 },
  save: { did: 'saved {whom} from death', kind: 'kindness', weight: 9 },
  comfort: { did: 'comforted {whom}', kind: 'kindness', weight: 4 },
  embrace: { did: 'embraced {whom}', kind: 'kindness', weight: 3 },
  kiss: { did: 'kissed {whom}', kind: 'odd', weight: 4 },
  kneel_to: { did: 'knelt before {whom}', kind: 'odd', weight: 5 },
  dance: { did: 'danced in the open for all to see', kind: 'odd', weight: 2 },
  // what people do for the fun of it (PASTIMES in minds.js)
  sing: { did: 'sang aloud for all to hear', kind: 'odd', weight: 2 },
  tale: { did: 'told a tale to whoever would listen', kind: 'odd', weight: 2 },
  boast: { did: 'boasted out loud in front of everybody', kind: 'odd', weight: 2 },
  wrestle: { did: 'wrestled with {whom} for sport', kind: 'odd', weight: 3 },
  prank: { did: 'played a harmless trick on {whom}', kind: 'odd', weight: 3 },
  // what no human can do
  power: { did: 'did something no human can do', kind: 'wonder', weight: 7 },
  lightning: { did: 'called lightning down from the sky', kind: 'wonder', weight: 8 },
  storm: { did: 'raised a storm out of a clear sky', kind: 'wonder', weight: 8 },
  clear_sky: { did: 'swept the storm from the sky with one movement of the hand', kind: 'wonder', weight: 7 },
  wind: { did: 'called up a wind that threw people down', kind: 'wonder', weight: 7 },
  frost: { did: 'turned the ground white with frost by a touch', kind: 'wonder', weight: 7 },
  fire: { did: 'made fire leap from the bare hand', kind: 'wonder', weight: 8 },
  quake: { did: 'made the ground shake', kind: 'wonder', weight: 8 },
  flood: { did: 'made the water rise', kind: 'wonder', weight: 8 },
  light: { did: 'shone with a light too strong to look at', kind: 'wonder', weight: 8 },
  dark: { did: 'drew darkness down in the middle of the day', kind: 'wonder', weight: 8 },
  fly: { did: 'rose from the ground and flew', kind: 'wonder', weight: 8 },
  chariot: { did: 'drove a chariot through the air', kind: 'wonder', weight: 9 },
  vanish: { did: 'vanished into thin air', kind: 'wonder', weight: 7 },
  appear: { did: 'stepped out of thin air', kind: 'wonder', weight: 7 },
  speed: { did: 'moved faster than the eye could follow', kind: 'wonder', weight: 6 },
  mist: { did: 'turned to mist', kind: 'wonder', weight: 8 },
  shape: { did: 'changed shape before your eyes', kind: 'wonder', weight: 8 },
  strength: { did: 'lifted what ten men could not lift', kind: 'wonder', weight: 6 },
  hammer: { did: 'threw a hammer that flew back to the hand', kind: 'wonder', weight: 8 },
  spear: { did: 'threw a spear that could not miss', kind: 'wonder', weight: 8 },
  weapon: { did: 'drew a weapon that shone as no forged thing shines', kind: 'wonder', weight: 7 },
  beasts: { did: 'called beasts that obeyed like hounds', kind: 'wonder', weight: 7 },
  grow: { did: 'made green things grow in a single breath', kind: 'wonder', weight: 7 },
  illusion: { did: 'made things appear that were not there', kind: 'wonder', weight: 7 },
  runes: { did: 'cut runes that burned in the air', kind: 'wonder', weight: 7 },
  song: { did: 'sang a spell that made the air ring', kind: 'wonder', weight: 6 },
  horn: { did: 'blew a horn that was heard through the whole valley', kind: 'wonder', weight: 7 },
  sleep: { did: 'put {whom} to sleep with a word', kind: 'wonder', weight: 6 },
  compel: { did: 'bent the will of {whom} with a look', kind: 'wonder', weight: 7 },
  heal: { did: 'healed {whom} with a touch', kind: 'wonder', weight: 8 },
  raise_dead: { did: 'raised {whom} from the dead', kind: 'wonder', weight: 10 },
  make_life: { did: 'made a living person where there was none: {whom}', kind: 'wonder', weight: 10 },
  bless: { did: 'laid a blessing on {whom}', kind: 'wonder', weight: 7 },
  curse: { did: 'laid a curse on {whom}', kind: 'horror', weight: 8 },
  give_power: { did: 'gave {whom} a power no human has', kind: 'wonder', weight: 9 },
  make_god: { did: 'raised {whom} to be a god', kind: 'wonder', weight: 10 },
  create: { did: 'made a thing out of nothing', kind: 'wonder', weight: 8 },
  destroy: { did: 'broke a house apart without touching it', kind: 'horror', weight: 9 },
};

// By what means, where that matters (a killing most of all).
export const HOWS = {
  lightning: 'with lightning out of the sky',
  fire: 'with fire',
  frost: 'with killing cold',
  wind: 'with a wind',
  hammer: 'with a thrown hammer',
  sledge: "with a smith's hammer",
  spear: 'with a thrown spear',
  blade: 'with a blade',
  axe: 'with an axe',
  arrow: 'with an arrow',
  fists: 'with bare hands',
  teeth: 'with the teeth',
  word: 'with a single word',
  look: 'with a look',
  beast: 'with a beast that obeyed',
  fall: 'by throwing them from a height',
  water: 'by drowning',
  curse: 'with a curse',
};

const clean = (s) => String(s).replace(/[<>]/g, '');

// What the game itself calls a power the list above does not hold: its name
// and its tip, as they stand in the game's own tables (never anything a
// player typed: the game looks them up by the power's id). One line of plain
// text each, or ''.
export const POWER_WORDS = { name: 60, tip: 220 };
export function ownWords(value, max) {
  if (typeof value !== 'string') return '';
  const s = value.replace(/[<>{}\\]/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : s.slice(0, max).replace(/\s+\S*$/, '');
}

// What a sight amounts to: { did, kind, weight, means }, or null for one that is
// not told at all (a key this file does not know, or a power nobody can see).
// s: { deed, how, power, name, tip, ended }. "power" is the id of a god's power
// in the game: it gives the plain deed "power" its own words, and a killing its
// means. A power with no words here is told with the game's own name and tip
// for it (name, tip), when the game sent them. "ended": the one who did it has
// made an end of it now.
export function deedOf(s) {
  if (!s || typeof s.deed !== 'string' || !Object.hasOwn(DEEDS, s.deed)) return null;
  const base = DEEDS[s.deed];
  const p = typeof s.power === 'string' && Object.hasOwn(POWERS, s.power) ? POWERS[s.power] : null;
  const ended = s.ended === true;
  if (s.deed === 'power') {
    if (typeof s.power === 'string' && UNSEEN.has(s.power)) return null;
    if (p) return { did: p[2], kind: p[0], weight: p[1], means: '', ended };
    const name = ownWords(s.name, POWER_WORDS.name);
    const tip = ownWords(s.tip, POWER_WORDS.tip);
    if (name || tip) return { did: base.did, kind: base.kind, weight: base.weight, means: '', ended, name, tip };
  }
  const means = typeof s.how === 'string' && Object.hasOwn(HOWS, s.how) ? HOWS[s.how] : (p && p[3]) || '';
  return { did: base.did, kind: base.kind, weight: base.weight, means, ended };
}

// One who is not named is "somebody"; a deed done to nobody in particular that
// still has a place for one reads the same way.
function told(d, who, whom, brief = false) {
  const did = `${who} ${d.did.replace('{whom}', () => whom || 'somebody')}${d.means ? ` ${d.means}` : ''}`;
  // What the gods call it, for a power nobody has put into a watcher's words yet.
  const called = !(d.name || d.tip) ? '' : brief ? (d.name ? ` (the gods call it "${d.name}")` : '')
    : ` (among the gods it is called ${[d.name && `"${d.name}"`, d.tip && `"${d.tip}"`].filter(Boolean).join(': ')}; those are their words for it, not what your eyes saw)`
;
  if (d.ended) return `${who} made an end of something that ${who} began before, with no more than their will. What it was: ${did}${called}. It is over now`;
  return `${did}${called}`;
}

// ---------------------------------------------------------------------------
// What somebody does to the one they are talking with, by typing it between
// *stars*. The game knows such a deed by its own word list, carries it out
// where others can see it, and sends the key with the talk line (scene.did);
// it sends "none" when the stars held nothing the game could do. Never text.
export const TALK_DEEDS = new Set(['strike', 'shove', 'grab', 'threaten', 'insult', 'mock', 'spit_on', 'piss_on', 'throw_at', 'steal',
  'help', 'give', 'feed', 'comfort', 'embrace', 'kiss', 'kneel_to']);

// scene.did of a talk line: '' (the game says nothing of it, or a key from a
// newer game), 'none', or a key. null when it is not a word at all.
export function readDid(scene) {
  if (!scene || scene.did === undefined) return '';
  if (typeof scene.did !== 'string') return null;
  return scene.did === 'none' || TALK_DEEDS.has(scene.did) ? scene.did : '';
}

// The lines the character is given about it, outside what the player typed.
export function didLines(did, who, nameOf) {
  if (!did) return [];
  if (did === 'none') {
    return ['Nothing was done to you just now. What stands between *stars* in their words is a gesture, or a thing they only say they do: you see them try or pretend, and it has not happened.'];
  }
  return [`${deedLine({ what: 'was_done', who, deed: did }, nameOf)} The game saw it happen: it is real, whatever their words say. Answer as one it was just done to.`];
}

// A line of the player is kept with the deed that went with it. A player's
// own words never hold angle brackets (cleanText), so the mark cannot be typed.
export const withDid = (message, did) => (TALK_DEEDS.has(did) ? `${message}<did ${did}>` : message);
export function splitDid(text) {
  const m = /^([\s\S]*)<did ([a-z_]+)>$/.exec(String(text));
  return m && TALK_DEEDS.has(m[2]) ? { text: m[1], did: m[2] } : { text: String(text), did: '' };
}
// The same line as the character reads it later, with what was real said outside the player's words.
export function saidWithDid(text) {
  const d = splitDid(text);
  return `<player_said>${d.text}</player_said>${d.did ? ` (What they did then was real, the game saw it: they ${DEEDS[d.did].did.replace('{whom}', 'you')}.)` : ''}`;
}

// What a villager is told when it happens. s: { what, who, whom, deed, how, power }.
// nameOf turns an id into the name this villager uses. '' for a sight that is not told.
export function deedLine(s, nameOf) {
  const d = deedOf(s);
  if (!d) return '';
  const who = s.who ? clean(nameOf(s.who)) : 'Somebody';
  if (s.what === 'was_done') return `It was done to YOU, just now: ${told(d, who, 'you')}.`;
  const own = s.dear && s.whom ? ` ${clean(nameOf(s.whom))} is one of your own.` : '';
  return `You saw it with your own eyes, just now: ${told(d, who, s.whom ? clean(nameOf(s.whom)) : '')}.${own}`;
}

// What stays with them for good. Names are written out as they are known now.
// Returns { about, eventType, mood, importance, note }, or null.
const MOOD_OF = { horror: 'afraid', wonder: 'curious', outrage: 'angry', kindness: 'grateful', odd: 'curious' };

export function deedMemory(s, nameOf) {
  const d = deedOf(s);
  if (!d) return null;
  const who = s.who ? clean(nameOf(s.who)) : 'somebody';
  const mine = s.what === 'was_done';
  const said = mine
    ? `It was done to me: ${told(d, who, 'me', true)}`
    : `I saw it myself: ${told(d, who, s.whom ? clean(nameOf(s.whom)) : '', true)}${s.dear ? ', and that is one of my own' : ''}`;
  return {
    about: s.who || s.whom || 'someone',
    eventType: mine ? 'done_to_me' : 'saw_deed',
    // One does not only fear for one's own: a wrong to them angers, and their death is grief.
    mood: s.dear && d.kind === 'horror' ? 'sad' : MOOD_OF[d.kind],
    // What is done to oneself weighs more than what one only saw.
    importance: Math.min(10, d.weight + (mine || s.dear ? 1 : 0)),
    note: `${said}.`,
  };
}

// Big enough that somebody may pray again though they have prayed today.
export const deedShakes = (s) => { const d = deedOf(s); return d !== null && d.weight >= 8; };

// For the game: how each deed and each power strikes those who see it, so that
// the body can react before the thought comes. { deeds: {key: [kind, weight]}, powers: {...}, unseen: [...] }
export function reflexTable() {
  return {
    deeds: Object.fromEntries(Object.entries(DEEDS).map(([k, d]) => [k, [d.kind, d.weight]])),
    powers: Object.fromEntries(Object.entries(POWERS).map(([k, p]) => [k, [p[0], p[1]]])),
    unseen: [...UNSEEN].sort(),
  };
}

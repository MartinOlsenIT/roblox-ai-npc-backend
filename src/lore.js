// A world has a lore: which world book its people are told.
//
//   ''     the ordinary book (world.js), for every world there has ever been
//   'sky'  the book of a True Sky God save: the long war of the gods is just over, Odin fell, Thor is king,
//          and the player is the smith's own child, known to everybody since the cradle
//
// The owner's rule (29 Dec 2026): the sky lore holds ONLY in sky saves, and the two must never mix. So the lore is
// not something a request can say and not a row that can be changed. It is the ending of the world's own id:
// "s_<playerId>_<n>_sky". A world IS its id, so its lore is fixed when it is opened, can never change afterwards,
// and an ordinary world can never be handed the sky book (or a sky world the ordinary one). It costs no row and no read.
//
// Three things keep the two apart:
//   1. the book        buildSystem (lib.js) starts every call for a sky world with SKY_WORLD_BOOK, to the letter
//                      the same each time, so that Claude's copy of it is read again at a tenth of the price
//   2. the words       everything else the AI reads was written for the ordinary world and calls the player
//                      "the newcomer". toSky turns that, and the few other lines that differ, at the one door
//                      every call goes through (askCharacter, common.js), and fromSky turns the answer back
//   3. who can be met  a request for a sky world that names one who is not of it (Odin, Loki, Heimdall, or
//                      Odin and Heimdall as old men on the road) is refused, and so is the sky god's key in
//                      an ordinary world (notOfThisWorld, asked by the router before any handler)
//
// No story secret is written here: this file is public, and the book holds only what a villager knows.

import { WORLD_BOOK, PLACES } from './world.js';

export const loreOf = (sessionId) => (typeof sessionId === 'string' && sessionId.endsWith('_sky') ? 'sky' : '');

// ---------------------------------------------------------------------------
// The sky book: the ordinary one, with these lines changed
// ---------------------------------------------------------------------------

const { mountain } = PLACES;

// (in place of the two first lines of "The gods")
const SKY_GODS = [
  '- To people here the gods are real, the way weather is real, and everybody old enough has seen what their war did. Nobody speaks of "a religion". They keep the customs, and they give so that they may be given to.',
  '- The long war of the gods, that the old songs called Ragnarok, is over. It lasted longer than any people can count, a hundred lifetimes and more, and it ended about twenty winters ago, in the time of those who are old now. They remember the last years: a sky that burned at night, three winters with no summer between, the ground shaking, and then a morning when it was still.',
  `- The earth stands, and it is scarred. The split ridges and burnt shelves above ${mountain} are from the war, and so are the great bones in the high bogs. Nobody builds up there.`,
  '- Odin fell in the war. The warriors say he sits in Valhall among the slain and will not come back, and that he is content there. People still raise a horn to him, as to a great king who is dead; they do not ask him for help.',
  '- Thor lived. He is king of the gods now, wounded and weary, in an Asgard that the war left in ruins and that the gods who lived are building again. He still guards ordinary people: thunder, storm, weather for the crops, strength against trolls and the dead. Most prayers go to him.',
  '- Freyja lives: love and seid, and half of the slain are hers. Frey gives good years and peace, Njord fish and calm water.',
  '- Loki and Heimdall are dead. They killed each other on the last day, as it was foretold. Nobody prays to either. Some spit when Loki is named.',
  '- Hel still keeps the dead who did not fall in battle, under the earth. Nobody asks her for anything.',
];

// (at the end of "The dark")
const SKY_DARK = [
  '- Not everything that fought the gods died. Giants still live in the high ridges and the ice, few and hiding: the old word is jotun. Some are as tall as three men, and some are said to take the shape of a great eagle. Herders have seen such an eagle over the passes.',
  '- There are lindworms too, great serpents with venom that kills grass and fish, in barrows and deep holes. Nobody here has seen one and lived to be believed.',
  '- The old people say that the night folk came with the war, out of the roots of the world, and stayed when it ended. Nobody knows more than that.',
];

// (in place of the line about the one newcomer)
const SKY_CHILD = '- Torstein the smith and his wife Asa had one child, grown now, whom everybody here has known since the cradle.';

// Where each change goes: the first words of the ordinary line it replaces, or follows.
const CHANGES = [
  { at: '- To people here the gods are real', put: SKY_GODS },
  { at: '- Thor guards ordinary people', put: [] },
  { at: '- There is one newcomer in the village', put: [SKY_CHILD] },
  { at: '- Other old places have a bad name after dark', keep: true, put: SKY_DARK },
  // (the owner, 29 Dec 2026: in a sky world the sun burns the night folk. Villagers know it as old people's talk)
  { at: '- Old people tell many things about the night folk', swap: ['that the sun takes their strength', 'that the sun burns them, so that such things are never seen by day'] },
];

const ordinaryLines = WORLD_BOOK.split('\n');

// False if the ordinary book was reworded so that a change no longer finds its line: the tests fail on it,
// and the sky book would then say something of both worlds.
export const skyBookIsWhole = CHANGES.every((c) => {
  const found = ordinaryLines.filter((line) => line.startsWith(c.at));
  return found.length === 1 && (!c.swap || found[0].includes(c.swap[0]));
});

export const SKY_WORLD_BOOK = ordinaryLines.flatMap((line) => {
  const change = CHANGES.find((c) => line.startsWith(c.at));
  if (!change) return [line];
  if (change.swap) return [line.replace(change.swap[0], change.swap[1])];
  return change.keep ? [line, ...change.put] : change.put;
}).join('\n');

export const bookOf = (lore) => (lore === 'sky' ? SKY_WORLD_BOOK : WORLD_BOOK);

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

// What the villagers call the player in a sky world, and the key the AI writes for them there.
export const SKY_PLAYER = "Torstein's child";
const SKY_PLAYER_KEY = 'torsteins_child';

// The sky god is the player in the shape that broke out of them (the key "sky"; world.js has the name for a sentence,
// which is the player's own). The words are the story's own (thread "Build True Sky God storyline", 29 Dec 2026).
// The owner, 31 Dec 2026: the god's name is Buri. "Sky" is no name, and the sky is not all they are god of: the sky, the
// weather, the upper heavens "etc". And nobody has to SAY the name: each one addresses them as their bond to them makes
// natural, as a son says father and a subject says lord. So everybody knows the name, and how they use it is their own.
export const SKY_NAME = 'Buri';
export const SKY_STYLE = 'god of the sky, of the weather, of the upper heavens, and of more than anybody has yet counted';
// How one who knew the child addresses the god: by their bond, not by a key.
const SKY_ADDRESS = `You address them as your bond to them makes natural: one who knew the child may still say "child" or "${SKY_PLAYER}", ` +
  `one who believes says "lord", and the name ${SKY_NAME} is for when it fits. "Sky" is no name, and you never call them that.`;
const SKY_SEEN = 'There is daylight about the head where there should be none, and the air round the hands smells of rain and iron';
export const SKY_GOD = {
  presence: `${SKY_PLAYER}, whom you have known since the cradle, and is not. ${SKY_SEEN}. ` +
    `No human now. It is told that their name is ${SKY_NAME}, and that they are a god; whether you hold that for true is your own (a god, Thor's mark, a changeling, a curse)`,
  speaker: `The one before you, speaking to you, is ${SKY_PLAYER}, whom you have known since the cradle, and is not. ${SKY_SEEN}. ` +
    `You can see that this is no human now. It is told that their name is ${SKY_NAME}, and that they are a god: ${SKY_STYLE}. ` +
    "Whether you hold that for true (a god, Thor's mark, a changeling, a curse) is for your own faith and temper to decide. " +
    `${SKY_ADDRESS} Whatever they say to you, small talk too, your answer shows that you see it, and that you knew the child: ` +
    'by awe, by fear, by pride or by defiance.',
  // (their voice from afar: an answer to a prayer, or words to one who is not near. The game sends the speaker "sky_voice")
  voice: `Nobody stands before you. A voice speaks inside your head, and you know it: it is ${SKY_PLAYER}, whom you have known since the cradle, ` +
    `and it is no human's voice now. It is ${SKY_NAME}, ${SKY_STYLE}. You are sure of whose voice it is, and you are on your knees. ${SKY_ADDRESS}`,
};

// The sky god as one a villager can pray to (the owner, 30 Dec 2026: he is a new god and must earn those who believe).
// Nobody believes at the start. The game keeps how far each villager believes, 0 to 100, and sends it with their thought
// (scene.faith.sky): the backend keeps no row for it and asks nothing more. From `from` on they may pray to him; below
// it a prayer to him is not prayed. His name is known to all (SKY_NAME); to believe that he is a god is another thing.
export const SKY_PRAYED = { key: 'sky', name: SKY_NAME, wonder: 20, from: 50, whole: 80 };

// What a villager is told of their own belief in him, in a thought. Only what they can know: what they have seen.
export function skyFaithLines(level) {
  if (!Number.isInteger(level) || level < SKY_PRAYED.wonder) return [];
  const what = `what ${SKY_PLAYER} has become`;
  if (level < SKY_PRAYED.from) {
    return [`You have seen ${what} do things no human can do. You have begun to wonder whether it is true, what is told: that a god stands there, ${SKY_NAME}. You are not sure of it, and you do not pray to them.`];
  }
  const pray = `(pray_to "${SKY_PRAYED.key}")`;
  if (level < SKY_PRAYED.whole) {
    return [`You have come to believe that ${what} is a god: ${SKY_NAME}, ${SKY_STYLE}. When you pray you may pray to them ${pray} as you would to Thor, and you may hold to the old gods beside them. In a prayer you address them as one does a god one trusts ("lord", or by name).`];
  }
  return [`You believe with your whole heart that ${what} is a god: ${SKY_NAME}, ${SKY_STYLE}, who walks here among you. When you pray, your prayer goes to them first ${pray}, before the old gods. In a prayer you address them as one does one's own god ("lord", "my lord", or by name).`];
}

// The name of a god in a sentence about a prayer, for a key that is not on the ordinary list of gods (world.js).
export const prayedName = (key) => (key === SKY_PRAYED.key ? SKY_PRAYED.name : undefined);

// Whole sentences first, then the word itself. Each is looked for as it stands in the ordinary prompts:
// test/worker-lore.test.js fails when one of the sentences is no longer there.
export const SKY_WORDS = [
  ['The one who came to the valley from outside is "the newcomer" unless a byname fits better', `The child of Torstein the smith, born and grown here, is "${SKY_PLAYER}" unless a byname fits better`],
  ['Odin and Thor are your gods.', 'Thor is your god, and you still raise a horn to Odin, who fell.'],
  // (the night folk's own page: the sun burns there. One who is several hundred years old can bear it for a while)
  ['The sun drains you hour by hour.', 'The sun burns your kind. A young one caught in the open by day burns. One with several hundred winters behind them can bear the sun for a while, keeping to shade and eaves, before it burns them too.'],
  ['the_newcomer', SKY_PLAYER_KEY],
  ['The newcomer', SKY_PLAYER],
  ['the newcomer', SKY_PLAYER],
];

export const toSky = (text) => (typeof text === 'string' ? SKY_WORDS.reduce((t, [from, to]) => t.replaceAll(from, to), text) : text);

// Every string in a value, through lists and objects (keys are left as they are).
export function deep(value, change) {
  if (typeof value === 'string') return change(value);
  if (Array.isArray(value)) return value.map((v) => deep(v, change));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(v, change)]));
  return value;
}

// Those nobody can pray to or meet in a sky world: fallen in the war. (wanderer and rig are Odin and Heimdall on the road.)
export const SKY_FALLEN = ['odin', 'loki', 'heimdall'];
const NOT_IN_SKY = new Set([...SKY_FALLEN, 'wanderer', 'rig', ...SKY_FALLEN.map((g) => `${g}_voice`)]);
const ONLY_IN_SKY = new Set(['sky', 'sky_voice']);

// The tools as a sky world is given them: the same, in the sky's words, with no fallen god to choose in a prayer, and with the new one.
export function toolsForSky(tools) {
  const walk = (value) => {
    if (typeof value === 'string') return toSky(value);
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== 'object') return value;
    const out = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
    // (a list of choices that names Thor and a fallen god is a list of gods)
    if (Array.isArray(out.enum) && out.enum.includes('thor') && SKY_FALLEN.some((g) => out.enum.includes(g))) {
      out.enum = out.enum.filter((g) => !SKY_FALLEN.includes(g));
      // (and the new god can be chosen. Who may choose him is said in the thought itself, and checked when it comes back)
      if (!out.enum.includes(SKY_PRAYED.key)) out.enum.push(SKY_PRAYED.key);
    }
    return out;
  };
  return walk(tools);
}

// What the AI answered in a sky world, in the words the rest of the code knows.
export function fromSky(input) {
  const back = deep(input, (s) => (/^torstein'?s[ _]child$/i.test(s.trim()) ? 'the_newcomer' : s.replaceAll(SKY_PLAYER_KEY, 'the_newcomer')));
  if (back && typeof back === 'object' && !Array.isArray(back) && SKY_FALLEN.includes(back.pray_to)) back.pray_to = 'nobody';
  return back;
}

// What the backend sends back to the game for a sky world (news, pages, lines for the screen), as text.
export const answerForSky = (text) => text.replaceAll('The newcomer', SKY_PLAYER).replaceAll('the newcomer', SKY_PLAYER);

// ---------------------------------------------------------------------------
// Who can be met
// ---------------------------------------------------------------------------

// The fields of a request where somebody is named by key, alone or in a list. Words somebody typed are never looked at.
const WHO = new Set(['speaker', 'visitor', 'god', 'who', 'whom', 'by', 'about', 'made_by', 'asker', 'partner', 'under']);
const WHO_LISTS = new Set(['people', 'sees', 'listeners', 'to', 'present']);

// The key of one who is named in this request and is not of this world, or null.
export function notOfThisWorld(body, lore) {
  const refused = lore === 'sky' ? NOT_IN_SKY : ONLY_IN_SKY;
  let found = null;
  const walk = (value, depth) => {
    if (found || depth > 6 || !value || typeof value !== 'object') return;
    for (const [key, v] of Array.isArray(value) ? value.entries() : Object.entries(value)) {
      if (typeof v === 'string') {
        if (WHO.has(key) && refused.has(v)) found = v;
      } else if (Array.isArray(v) && WHO_LISTS.has(key)) {
        const hit = v.find((x) => typeof x === 'string' && refused.has(x));
        if (hit) found = hit;
        else walk(v, depth + 1);
      } else walk(v, depth + 1);
      if (found) return;
    }
  };
  walk(body, 0);
  return found;
}

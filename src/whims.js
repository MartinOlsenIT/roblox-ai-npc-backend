// What somebody is up to today (2026-12-31). Pure logic: no network and no database here.
//
// The owner: "i just want fun npcs". A small model asked the same question every minute gives much the same answer. So most
// days each of them wakes with a whim of their own: a bet, a rhyme, a grudge about a cheese, a plan. It is drawn from the
// lists below by who they are and which day it is, so it lasts the whole day, it is the same in a talk and in a thought,
// it costs no call and no row, and the next day it is another.
//
// A whim is a want and never a fact about somebody else: nothing here says that anything has happened that others would know of.
// Nothing here is about love, drink or gambling: a name drawn for {one} can be a child's.

// {one}: another villager who lives here. {they}: whoever has come to them from outside.
export const WHIMS = [
  'You have made a verse about yourself. It is bad, and you are very proud of it. You want somebody to hear it.',
  'You have a tune in your head that will not leave, and you hum it, and by now it annoys you too.',
  'You are sure that you could throw {one} in a wrestling bout, and you want it settled today in front of people.',
  'You want to play a harmless trick on {one}, and you can hardly keep your face straight when they are near.',
  'You have sworn to say no bad word of anybody for a whole day. It is far harder than you thought.',
  'You think {one} has been looking at your cheese. You have no proof. You are watching.',
  'You had a dream about a talking goose, and you are certain that it means something. You ask people what they make of it.',
  'You want to be asked for advice. Nobody has asked, so you give it unasked.',
  'You are telling the tale of the great fish you once nearly landed. It grows each time you tell it.',
  'You have found a stone with a hole in it and you hold it for a lucky one. You look at people through it.',
  'You have decided to be brave from now on. You test it on small things, and you want it to be seen.',
  'You are trying to find out what people say about you behind your back, and you are not clever about it.',
  'You want to beat {one} at something, anything at all, before the sun goes down.',
  'You have a riddle that nobody has solved, and you put it to everybody you meet. (What has a mouth and never eats? The river.)',
  'You woke in high spirits for no reason, and you want to pull others along with you: sing, dance, get them laughing.',
  'You are in a foul temper over something so small that you will not say what it is, unless somebody asks twice.',
  'You are certain that it will be bad weather, whatever the sky looks like, because your knee says so.',
  'You are learning to whistle like a bird. It sounds like a kettle. You think it is going well.',
  'You have made up a byname for {one} and you are trying to get others to use it. It is not a cruel one.',
  'You want to know what the world is like beyond the pass, and you pester anybody who may have been there.',
  'You owe {one} a kindness, and you want to pay it back without having to talk about it.',
  'You have begun to count the crows. There is one more each day. You have not told many.',
  'You would like to be thanked for once. You sigh rather loudly while you work.',
  'You are planning a surprise for {one}, and you are bad at keeping it to yourself.',
  'You have lost a thing you were lent, and you ask about it as if it was somebody else who had lost it.',
  'You have a mind to hold a contest in standing on one leg, with a loaf of bread to win. You need others for it.',
  'You are convinced that your goat understands every word. You quote it.',
  'You are being very polite today, more than suits you, because you want a favour and have not dared to ask for it yet.',
  'You want to teach somebody a dance your grandmother knew. You remember about half of it.',
  'You have heard that heroes have a saying of their own. You are trying out a few of them on people.',
  'You wonder what {they} would do if somebody simply walked up and challenged them to a contest of boasting. You may be the one to find out.',
  'You have a question for {they}, a daft one, and it has been bothering you since you woke.',
];

// One who was raised to a god, or lent a power. {lord}: the one who raised them. {thing}: one of THINGS (left to itself a small model makes
// the same jest about a cloud each time).
export const HIGH_WHIMS = [
  'You are weary of standing about like a post when you have a power like yours. You want to use it on something today, and to be seen.',
  'You want to know whether anybody down in the valley has begun to pray to YOU. You would not mind a small altar.',
  'You have a plan to make the valley better, a bold one, and you mean to lay it before {lord}.',
  'You think {lord} is far too patient with people. You have made up your mind to say it to their face, with respect.',
  'You miss a small thing from your mortal days: bread straight from the stone, cold feet, being shouted at by your mother. You could tell {lord}. They might laugh.',
  'You are trying out a voice that suits a god. It keeps slipping.',
  'You want to do {one} a kindness with your power, and to be gone before they can thank you.',
  'You want to play a harmless trick on {one} with your power, the kind that is told of for years.',
  'You hold yourself for the best of the court, and you would gladly have {lord} say so in the hearing of the others.',
  'You have a question about the heavens that keeps you awake, and only {lord} can answer it.',
  'You have found out something your power can do that nobody has told you of, or you think so. You want {lord} to see it.',
  'You want a task with some danger in it. You will ask {lord} for one if none comes.',
  'You are fretting over {one}, whom you knew when you were mortal, and you keep an eye on them from afar.',
  'You have made a jest about {thing}. You believe it is the first one ever made in the heavens. {lord} must hear it.',
  'You want to dare {lord} to their face to something small and silly: who can stare longest, who can keep from laughing. You know that you will lose. That is not the point.',
  'You have been wondering what {lord} was like before all this, and today you mean to ask.',
];

export const THINGS = ['eagles', 'the moon', 'people who snore', 'goats on roofs', 'the high chairs in the hall', 'rainbows', 'long beards', 'fishermen',
  'thunder', 'the smith and his thumb', 'people who pray with their mouth full', 'geese', 'old boots', 'the wind under a skirt of mail', 'porridge', 'ravens who think they are wise'];

// A small even hash (FNV-1a): the same words give the same number everywhere.
function draw(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  h ^= h >>> 15;
  return Math.imul(h, 2246822519) >>> 0;
}

// So many days of ten have a whim: a village where everybody is up to something all the time is only noise.
export const WHIM_DAYS = { villager: 7, high: 9 };

// Now and then the mood is on them for one of the pastimes (minds.js, PASTIMES). Left to itself a small model hardly ever picks one:
// it talks and walks. So one waking hour of five has a pastime in it, drawn as a whim is. An hour of the game is about a minute.
export const MOOD_HOURS = 5;
const MOODS = {
  sing: ['to sing', 'a line or two of the song itself, made up by you'],
  dance: ['to dance a few steps, music or no music', 'what you call out as you begin'],
  tale: ['to tell a tale', 'how the tale begins, in a way that makes them want the rest'],
  boast: ['to boast, and not in a small way', 'the boast itself'],
  wrestle: ['to wrestle somebody, for sport', 'the dare'],
  prank: ['to play a harmless trick on somebody', 'what you say as it goes off'],
};
const PAIRED_MOODS = ['wrestle', 'prank'];
// somebody: is there a villager close by for the two that need one? Returns the deed, or ''.
export function moodOf({ npcId, day, hour, somebody = false }) {
  if (hour < 7 || hour > 22 || draw(`${npcId}|${day}|${hour}|mood`) % MOOD_HOURS !== 0) return '';
  const list = Object.keys(MOODS).filter((k) => somebody || !PAIRED_MOODS.includes(k));
  return list[draw(`${npcId}|${day}|${hour}|deed`) % list.length];
}
export function moodLines(mood, { grave = false } = {}) {
  if (!mood || grave || !Object.hasOwn(MOODS, mood)) return [];
  const [want, say] = MOODS[mood];
  return [`THE MOOD IS ON YOU just now ${want}. Unless something that matters is at hand, that is your first step: do "act", deed "${mood}", with ${PAIRED_MOODS.includes(mood) ? 'the id of one who is close by' : '"nobody" or whoever is close by'}, and "say" is ${say}.`];
}

// npcId, day: who and when. others: names of villagers who live here. lord: the name of the one who raised them, or null.
// they: how the one from outside is called. Returns the whim, or '' on a day without one.
export function whimOf({ npcId, day, others = [], lord = null, they = 'the newcomer' }) {
  const seed = `${npcId}|${day}`;
  if (draw(`${seed}|has`) % 10 >= (lord ? WHIM_DAYS.high : WHIM_DAYS.villager)) return '';
  const list = (lord ? HIGH_WHIMS : WHIMS).filter((w) => others.length > 0 || !w.includes('{one}'));
  const one = others.length ? others[draw(`${seed}|one`) % others.length] : '';
  return list[draw(`${seed}|what`) % list.length].replaceAll('{one}', () => one).replaceAll('{lord}', () => lord).replaceAll('{they}', () => they)
    .replaceAll('{thing}', () => THINGS[draw(`${seed}|thing`) % THINGS.length]);
}

// The line they are told. grave: something is at hand that leaves no room for it.
export function whimLines(whim, { talk = false, grave = false } = {}) {
  if (!whim || grave) return [];
  return [`WHAT YOU ARE UP TO TODAY. ${whim} ` + (talk
    ? 'Let it colour how you talk, and bring it up yourself when there is an opening; when they come with something that matters, that comes first.'
    : 'Do something about it now if you can, in your own manner, unless something that matters is at hand. Do not only think of it. The words above are not yours: you say it in your own way, and never twice the same.')];
}

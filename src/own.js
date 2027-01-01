// What one is and can do, beyond a mortal (2026-12-31). Pure logic: no network and no database here.
//
// The owner: one who has been raised to a god, or given a power, must know it. They must know what their own powers
// are, and when the one who raised them tells them to watch over somebody, strike somebody down or put a power to
// use, they do it in the world, so that they are more than talk.
//
// The game keeps who has been raised and what they can do, and sends it with each talk and thought (scene.own): the
// game's own fixed words, never anything typed. The backend keeps no row for it. It words it for the AI, and lets the
// answer of a talk carry three steps more: guard somebody, strike somebody down, use one of their own powers.
// It is general: any god can stand as the one who raised them (the sky god in a sky world, Odin or Thor in another).

import { cleanText, validateId, isPlainObject, noTags } from './lib.js';
import { GODS, OTHER_GODS } from './world.js';
import { prayedName, notOfThisWorld } from './lore.js';

export const OWN = {
  powersMax: 8,
  titleMax: 80,
  nameMax: 40,
  doesMax: 120,
  rivalsMax: 8,
};

// What a power is aimed at.
export const AIMS = ['foe', 'living', 'place', 'self'];
// What they can be under an order to do, as the game keeps it.
export const ORDERS = ['follow', 'ward', 'hold', 'guard', 'strike', 'use'];
// The steps of a talk that only one with something of their own can take.
export const OWN_STEPS = ['guard', 'strike', 'power', 'contest'];
// In a step: whoever is a foe here (the game picks them: the night folk, giants, whoever has drawn on the village).
export const FOES = 'foes';

const KEY = /^[A-Za-z0-9_]{1,40}$/;
// What they are: raised to a god, or a mortal still who was lent a power (a champion).
export const KINDS = ['god', 'champion'];
// What they may do of their own will, in a thought, as the game says it can show it just now (scene.own.will). The game keeps
// the pauses between: a list without "seek_lord" means that they have been with their lord a moment ago, or cannot come to them.
// contest: a trial of powers in sport with another god under the same lord, before his eyes (scene.own.rivals: who is free for it).
export const WILLS = ['seek_lord', 'power', 'strike', 'contest'];
export const NOTHING = { under: '', as: 'god', title: '', powers: [], order: null, foes: null, will: [], free: null, rivals: [] };
const has = (own) => Boolean(own && (own.under || own.title || own.powers.length));

const lordName = (key) => prayedName(key) || GODS[key] || OTHER_GODS[key];

// The name of the one who raised them, or null.
export const masterOf = (own) => (own && own.under ? lordName(own.under) : null);

// scene.own, from the game. undefined: nothing of their own. null: the scene is wrong.
// lore: the world's lore ('' or 'sky'). A god who is not of this world is no lord in it: it is as if no lord was named.
export function readOwn(scene, lore = '') {
  const raw = scene.own;
  if (raw === undefined) return NOTHING;
  if (!isPlainObject(raw)) return null;
  // (a god from a newer game that the backend has no name for is no lord here)
  if (raw.under !== undefined && typeof raw.under !== 'string') return null;
  const under = typeof raw.under === 'string' && lordName(raw.under) && !notOfThisWorld({ god: raw.under }, lore) ? raw.under : '';
  if (raw.title !== undefined && typeof raw.title !== 'string') return null;
  const title = noTags(cleanText(raw.title || '', OWN.titleMax));

  if (raw.powers !== undefined && (!Array.isArray(raw.powers) || raw.powers.length > OWN.powersMax)) return null;
  const powers = [];
  for (const p of raw.powers || []) {
    if (!isPlainObject(p) || typeof p.id !== 'string' || !KEY.test(p.id) || typeof p.does !== 'string') return null;
    if (p.name !== undefined && typeof p.name !== 'string') return null;
    const does = noTags(cleanText(p.does, OWN.doesMax));
    if (!does || powers.some((x) => x.id === p.id)) continue;
    powers.push({ id: p.id, name: noTags(cleanText(p.name || '', OWN.nameMax)), does, on: AIMS.includes(p.on) ? p.on : 'self' });
  }

  let order = null;
  if (raw.order !== undefined && raw.order !== null) {
    if (!isPlainObject(raw.order)) return null;
    const { what, on, power } = raw.order;
    if (on !== undefined && on !== null && !validateId(on)) return null;
    // (an order from a newer game that has no words here is as if there was none)
    if (ORDERS.includes(what)) order = { what, on: on || null, power: powers.find((p) => p.id === power) || null };
  }
  // (how many foes the game sees near them now, if it says: 0 is an answer too)
  if (raw.foes !== undefined && !(Number.isInteger(raw.foes) && raw.foes >= 0 && raw.foes <= 99)) return null;
  if (raw.will !== undefined && (!Array.isArray(raw.will) || raw.will.length > 10)) return null;
  const will = WILLS.filter((w) => (raw.will || []).includes(w) && (w === 'power' ? powers.length > 0 : under !== ''));
  // (which of their powers would do something just now, if the game says: only those are offered to their own will)
  if (raw.free !== undefined && (!Array.isArray(raw.free) || raw.free.length > OWN.powersMax || !raw.free.every((f) => typeof f === 'string' && KEY.test(f)))) return null;
  const free = raw.free === undefined ? null : raw.free.filter((f) => powers.some((p) => p.id === f));
  if (raw.rivals !== undefined && (!Array.isArray(raw.rivals) || raw.rivals.length > OWN.rivalsMax || !raw.rivals.every(validateId))) return null;
  const rivals = [...new Set(raw.rivals || [])];
  const cannot = (w) => (w === 'power' && free && free.length === 0) || (w === 'contest' && rivals.length === 0);
  return {
    under, as: KINDS.includes(raw.as) ? raw.as : 'god', title, powers, order, foes: raw.foes === undefined ? null : raw.foes,
    will: will.filter((w) => !cannot(w)), free, rivals,
  };
}

const AIM_WORDS = {
  foe: 'aimed at a foe',
  living: 'laid on one of the living',
  place: 'worked on a place',
  self: 'worked on yourself',
};
const powerName = (p) => (p.name ? `${p.id} ("${p.name}")` : p.id);

function orderWords(order, nameOf) {
  const them = order.on ? nameOf(order.on) : null;
  switch (order.what) {
    case 'follow': return 'follow them wherever they go';
    case 'ward': return 'stay by them and keep all harm from them';
    case 'hold': return 'hold the place where you stand';
    case 'guard': return them ? `watch over ${them} and keep them from harm` : null;
    case 'strike': return them ? `strike ${them} down` : 'strike down their foes';
    case 'use': return order.power ? `use your power ${powerName(order.power)}${them ? ` on ${them}` : ''}` : null;
    default: return null;
  }
}

// What they are told of themselves, in a talk and in a thought.
// lord: the one who speaks to them is the one who raised them (a talk). talk: the answer can carry steps.
// whoId: the id of the one they speak with, as they are told it.
export function ownLines(own, { nameOf, lord = false, talk = false, whoId = '' } = {}) {
  if (!has(own)) return [];
  const master = own.under ? lordName(own.under) : null;
  const lines = [];
  if (master && own.as === 'champion') {
    lines.push(`WHAT YOU ARE NOW. You are a mortal still, and more than you were${own.title ? `: you are ${own.title}` : ''}. It was ${master} who chose you and lent you a share of their power, ` +
      'and they are your lord. You are still yourself, with your own temper and your own mind, and you know what it is worth to be chosen.');
  } else lines.push(master
    ? `WHAT YOU ARE NOW. You are no mortal any more${own.title ? `: you are ${own.title}` : ''}. It was ${master} who raised you, out of the mortal you were, ` +
      'and they are your lord: you are a god under them, and your power is a share of theirs. You remember your mortal life, your kin and the valley, and you are still yourself, ' +
      'with your own temper and your own mind. You do not speak as a villager awed by a god: you speak as one who has been lifted, who serves, and who knows what that is worth.'
    : `WHAT YOU ARE NOW. ${own.title ? `You are ${own.title}. ` : ''}There is power in you that no mortal has, and you know it.`);
  if (own.powers.length) {
    lines.push('YOUR OWN POWERS. You have these and no others, and each does only what is said of it. You know them as you know your own hands:');
    for (const p of own.powers) lines.push(`- ${powerName(p)}: ${p.does} (${AIM_WORDS[p.on]})`);
  }
  if (own.order && master) {
    const words = orderWords(own.order, nameOf);
    if (words) {
      lines.push(`YOUR LORD'S ORDER. ${master} has told you to ${words}, and you are about it now. You keep to it until they release you or give you another: ` +
        `nothing you now choose to do takes you from it${!talk && own.will.length ? ', though you may use a power of yours or bring them word meanwhile' : ''}.`);
    }
  }
  if (own.foes !== null && own.foes !== undefined) {
    lines.push(own.foes > 0
      ? `FOES. ${own.foes === 1 ? 'One foe' : `${own.foes} foes`} of ${master ? 'your lord' : 'yours'} ${own.foes === 1 ? 'is' : 'are'} in sight of you now: the night folk, or others who have come against the valley. In a step they are "${FOES}".`
      : 'FOES. No foe is in sight of you now.');
  }
  if (lord) {
    lines.push('The one speaking to you now is your lord. You address them as your bond to them makes natural ("lord", "my lord"), seldom by their bare name. ' +
      'You may speak your mind to them, plainly and briefly, as a trusted one does. But what your lord tells you to do, you do, if there is a step for it: ' +
      'the action is not "refuse", and the step is in "then".');
  }
  if (talk) {
    const them = whoId ? `"${whoId}"` : 'their id';
    lines.push('STEPS OF YOUR OWN, besides the others. Each is one entry of "then", and without the entry it does not happen:');
    lines.push(`- do "guard": watch over somebody and keep them from harm, until you are told otherwise. "with" is the villager's id; to stay by the one you speak with, "with" is ${them}. ` +
      'To keep watch over a place instead, "with" is "nobody" and "at" is the place, or "here".');
    if (own.powers.length) {
      lines.push(`- do "power": use one of your own powers, once. "power" is its id (for example "${own.powers[0].id}"). Whom it is for goes in "with": a villager's id, or ${them} for the one you speak with. ` +
        `A power worked on a place takes the place in "at" (or "here"). For a power aimed at a foe, "with" may be "${FOES}": whoever is a foe here.` +
        (master ? ' A power aimed at a foe you loose at your lord\'s word, and when they give it the entry is there at once.' : ' A power aimed at a foe is not for a talk like this one.'));
    }
    if (master) {
      lines.push(`- do "strike": when your lord tells you to strike somebody down: go at the villager in "with" with all you have, until they are down. ` +
        `When they name nobody ("my foes", "them", "whoever comes"), "with" is "${FOES}": you know a foe of your lord when you see one, and you do not ask for names.`);
    }
    if (master && own.rivals.length) {
      lines.push('- do "contest": when your lord bids you try your powers against another god of their court, in sport and before their eyes: ' +
        `"with" is ${own.rivals.map((id) => `${id} (${nameOf(id)})`).join(' or ')}, ` +
        'or "nobody" when none is named. Nobody is harmed. When it is over it is your lord who says who was the better.');
    }
    lines.push('If you say that you watch over somebody or something, strike, or use a power, the entry for it is in "then": "stroll" is not it. What none of your powers can do, you say that you cannot.');
  }
  if (!talk && own.will.length) {
    const usable = own.powers.filter((p) => !own.free || own.free.includes(p.id));
    const foePower = usable.some((p) => p.on === 'foe');
    lines.push('OF YOUR OWN WILL. You are no post that stands until it is spoken to: what you want to do, you do, and nobody has to ask you. Besides the other steps you can now also take these. ' +
      'A thought alone moves nothing: if you think that you want to do one of them, it is among your steps.');
    if (own.will.includes('seek_lord')) {
      lines.push(`- do "seek_lord": go to ${master}, wherever they are (you come to them through the air if it is far), and say to their face what is in "say". For something they will be glad, struck or amused to hear from you: ` +
        'what you have seen or fear, news of somebody, a question, a plan, a jest, a boast, a complaint, a wish, a dare. Something of your own that begins a talk, in one or two short lively sentences. ' +
        'Never that all is quiet or that you stand your watch, and never what you have told them before. Do not open with their name and title each time.');
    }
    if (own.will.includes('power')) {
      lines.push(`- do "power": use one of your own powers because you want to: to help, to mend, to show what you can, or for a harmless jest. "power" is its id: just now ${usable.map((p) => p.id).join(', ')}. "with" is whom it is for (a villager's id), or "at" is the place. ` +
        (foePower ? `One aimed at a foe you loose only at foes who are in sight ("with" is "${FOES}"), and never at one of the valley.` : 'You harm nobody of the valley with it.'));
    }
    if (own.will.includes('contest')) {
      lines.push(`- do "contest": challenge another god under ${master} to a trial of powers, in sport, before your lord's eyes, and let him say who was the better. "with" is one of these: ` +
        `${own.rivals.map((id) => `${id} (${nameOf(id)})`).join(', ')}. "say" is your challenge, or what you call out to your lord as it begins. Nobody is harmed. Your lord is never the other one: a dare to them you say to their face, with "seek_lord". A rare and merry thing, for when you are proud, bored or stung by something they said.`);
    }
    if (own.will.includes('strike')) lines.push(`- do "strike", with "${FOES}": go at the nearest foe with all you have. Only when foes are in sight. One of the valley you do not strike down unless your lord says so, however much you would like to.`);
  }
  return lines;
}

// Foes are in sight and they may go at them: the last thing they are told, for among the rest of it a small model never saw it.
export function foesNowLines(own) {
  if (!(own.foes > 0) || !own.will.some((w) => w === 'strike' || w === 'power')) return [];
  const powers = own.will.includes('power') ? own.powers.filter((p) => p.on === 'foe' && (!own.free || own.free.includes(p.id))).map((p) => p.id) : [];
  const ways = [own.will.includes('strike') ? '"strike"' : '', powers.length ? `"power" (${powers.join(', ')})` : ''].filter(Boolean);
  if (!ways.length) return [];
  return [`FOES ARE IN SIGHT, here and now (${own.foes}), and that comes before whims and plans. You are no mortal who hides behind a door: you have the strength to end this, and nobody has to bid you. ` +
    `Unless your own temper truly holds you back, your first step is ${ways.join(' or ')}, with "${FOES}", and "say" is what you call out as you go at them.`];
}

// One of the steps of their own will, in a thought, made safe, or null. partner: the real id in "with". people: whom they can name.
export function willStep(raw, { own, known, at, partner, say, about }) {
  if (!own.will.includes(raw.do)) return null;
  const plain = { at: null, with: null, say, reply: '', about: null };
  // (there must be something to say: nobody flies across the valley to stand mute)
  if (raw.do === 'seek_lord') return say === '' ? null : { do: 'seek_lord', ...plain, with: own.under, about };
  if (raw.do === 'contest') return own.rivals.includes(partner) ? { do: 'contest', ...plain, with: partner } : null;
  const foes = own.foes === null || own.foes > 0;
  // (whoever they name, it is the foes they go at: one of the valley is struck only at their lord's word)
  if (raw.do === 'strike') return foes && raw.with === FOES ? { do: 'strike', ...plain, with: FOES } : null;
  const power = own.powers.find((p) => p.id === raw.power && (!own.free || own.free.includes(p.id)));
  if (!power) return null;
  const step = { do: 'power', ...plain, power: power.id };
  if (power.on === 'self') return step;
  if (power.on === 'place') return { ...step, at };
  if (power.on === 'foe') return foes && raw.with === FOES ? { ...step, with: FOES } : null;
  return known.includes(partner) ? { ...step, with: partner } : null;
}

// One of the three steps, made safe, or null.
// partner: the id the AI wrote in "with" (already turned to a real id). ctx: { own, lord, who (spoken with), known (living villagers) }.
// playerId: the player behind the one spoken with, whatever shape they speak in: naming them is naming the one spoken with.
export function ownStep(raw, { own, lord, who, known, at, partner, plain, playerId = null }) {
  if (!has(own)) return null;
  const villager = known.includes(partner) && partner !== who && partner !== playerId;
  const foes = raw.with === FOES;
  const them = partner === who || (playerId !== null && partner === playerId);
  if (raw.do === 'guard') {
    if (villager) return { do: 'guard', ...plain, with: partner };
    if (them) return { do: 'guard', ...plain };
    // (a place: they keep watch there, or where they stand)
    return at || raw.at === 'here' ? { do: 'guard', ...plain, with: null, at } : null;
  }
  if (raw.do === 'strike') {
    if (!lord || !own.under) return null;
    if (foes) return { do: 'strike', ...plain, with: FOES };
    return villager ? { do: 'strike', ...plain, with: partner } : null;
  }
  if (raw.do === 'contest') return lord && own.under && own.rivals.length ? { do: 'contest', ...plain, with: own.rivals.includes(partner) ? partner : null } : null;
  if (raw.do === 'power') {
    const power = own.powers.find((p) => p.id === raw.power);
    if (!power) return null;
    const step = { do: 'power', ...plain, with: null, power: power.id };
    if (power.on === 'self') return step;
    if (power.on === 'place') return { ...step, at };
    if (power.on === 'foe') {
      if (!lord) return null;
      if (foes) return { ...step, with: FOES };
      return villager ? { ...step, with: partner } : null;
    }
    // (laid on one of the living: a villager, or the one they speak with)
    if (villager) return { ...step, with: partner };
    return them ? { ...step, with: who } : null;
  }
  return null;
}

// A step of their own in plain words, as in "I would ...". them: the name, or "them" for the one it was said to.
export function ownStepWords(step, them, place) {
  const whom = step.with === FOES ? 'their foes' : them;
  switch (step.do) {
    case 'guard': return step.with ? `watch over ${whom}` : place ? `keep watch at ${place}` : 'keep watch here';
    case 'strike': return `strike ${whom} down`;
    case 'contest': return `try my powers against ${step.with ? whom : 'another god of the court'} in sport, before my lord`;
    case 'power': {
      const name = String(step.power || '').replace(/_/g, ' ');
      if (step.with) return `use my power (${name}) on ${whom}`;
      return place ? `use my power (${name}) at ${place}` : `use my power (${name})`;
    }
    default: return null;
  }
}

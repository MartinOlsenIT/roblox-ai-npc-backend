// What a talk leads to (2026-12-27). Pure logic: no network and no database here.
//
// Until now a talk was words. A villager could say "I will wait for you by the boathouse" and stay where they stood,
// because the answer carried one action from a short list and the game acted on two of them. Now the answer carries a
// plan, in the same shape as the plan of a thought (minds.js): up to three steps that the game does at once, for
// everybody to see. Besides the steps of an ordinary day there are four that only a talk can lead to: follow the one
// spoken with, wait for them at a place, lead them to a place, fetch somebody.
//
// What was agreed is kept as an errand until the game says how it went: done, broken, or (for one who waited) that the
// other never came. The villager remembers that in the backend's own words, and thinks of the errand while it lasts.
//
// A game that can do this says so (scene.plan). An older game gets the old answer and the old tool.

import { validateId, isInt, isPlainObject, speechOnly, noTags, isGuest, isGod, presenceOf, SAFETY_MESSAGE } from './lib.js';
import { STEPS, TALK_STEPS, ACTS, PASTIMES, PAIRED, NEWCOMER, MIND_LIMITS, cleanSteps, withPastime } from './minds.js';
import { OWN_STEPS, NOTHING, ownStepWords } from './own.js';

export const ERRAND = {
  folkMax: 60,           // the living villagers the game may name in one talk
  freshMs: 30 * 60_000,  // an errand nobody has reported on is forgotten by the thoughts after this long
  shown: 40,             // on the owner's page
};

// How the game may say an errand ended.
export const ERRAND_STATES = ['done', 'broken', 'stood_up'];

// What the villager can answer besides the plan itself.
export const REPLY_ACTIONS = ['none', 'refuse', 'safety_break'];

// The scene of a talk, from a game that can carry out a plan. null: the scene is wrong. undefined fields stay out.
export function readPlanScene(scene) {
  if (scene.plan === undefined) return { plan: false, places: [], people: [], folk: null, acts: false, pastimes: false, eyes: false, cries: false, bound: '' };
  if (typeof scene.plan !== 'boolean') return null;
  const list = (value, max) => (Array.isArray(value) && value.length <= max && value.every(validateId) ? [...new Set(value)] : null);
  const places = scene.places === undefined ? [] : list(scene.places, MIND_LIMITS.listMax);
  const people = scene.people === undefined ? [] : list(scene.people, MIND_LIMITS.listMax);
  const folk = scene.folk === undefined ? null : list(scene.folk, ERRAND.folkMax);
  if (!places || !people || (scene.folk !== undefined && !folk)) return null;
  if (scene.acts !== undefined && typeof scene.acts !== 'boolean') return null;
  if (scene.pastimes !== undefined && typeof scene.pastimes !== 'boolean') return null;
  if (scene.cries !== undefined && typeof scene.cries !== 'boolean') return null;
  // (bound: a power holds this one's mind. The game sets it after its own check of that power; it is never read out of what was typed.
  // A key from a newer game is not a binding.)
  if (scene.bound !== undefined && typeof scene.bound !== 'string') return null;
  return { plan: scene.plan, places, people, folk, acts: scene.acts === true, pastimes: scene.pastimes === true, eyes: true, cries: scene.cries === true, bound: BOUNDS.includes(scene.bound) ? scene.bound : '' };
}

// A power that holds a mind: the gaze of the blood, or a god's will. Then they do what they are told, and cannot refuse.
export const BOUNDS = ['blood', 'god'];
const BOUND_BY = {
  blood: 'The one before you has looked into you, and their gaze has taken hold of your mind',
  god: 'The god before you has laid their will on your mind',
};
export const boundLines = (bound) => (BOUNDS.includes(bound) ? [
  `A POWER HOLDS YOUR MIND. ${BOUND_BY[bound]}: your will is not your own. What they now tell you to do, you do at once, if there is a step for it. ` +
    'You cannot refuse, bargain, delay, lie, flee or cry out, and the action is never "refuse". You speak little and flatly, as one who walks in sleep; ' +
    'you do not argue and you do not ask why. What there is no step for you cannot do: then you only stand. Some part of you knows this is not your will, and cannot stop it.',
] : []);

// How a line of a talk left them toward the one they talk with. It moves their trust in that one a step (regards), and the
// game shows the player that it did. Most lines leave it as it was.
export const REGARDS = ['same', 'warmer', 'colder', 'afraid', 'angry'];
export const REGARD = { start: 5, perDay: 2 };

// row: { level, game_day, moved } or null. Returns the new { level, moved }, and whether the level changed.
export function movedRegard(row, regard, gameDay) {
  const level = row ? row.level : REGARD.start;
  const today = row && row.game_day === gameDay ? row.moved : 0;
  const step = regard === 'warmer' ? 1 : REGARDS.includes(regard) && regard !== 'same' ? -1 : 0;
  if (!step || Math.abs(today + step) > REGARD.perDay) return { level, moved: today, changed: false };
  const next = Math.max(0, Math.min(10, level + step));
  return { level: next, moved: today + step, changed: next !== level };
}

export const regardUpsert = (env, sessionId, npcId, about, trust, gameDay, now) => env.DB.prepare(
  `INSERT INTO regards (session_id, npc_id, about, level, game_day, moved, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT (session_id, npc_id, about) DO UPDATE SET level = excluded.level, game_day = excluded.game_day, moved = excluded.moved, updated_at = excluded.updated_at`,
).bind(sessionId, npcId, about, trust.level, gameDay, trust.moved, now);

// A word kept or broken is a deed, and it moves trust as a line of talk does: the one they waited for never came (colder),
// or came as they said they would (warmer). Returns the regard, or null where the errand says nothing of the asker's word.
export function errandRegard(steps, state) {
  if (boundOf(steps)) return 'afraid';
  if (state === 'stood_up') return 'colder';
  if (state === 'done' && steps.some((s) => s.do === 'wait')) return 'warmer';
  return null;
}

export const regardLine = (level) => `How far you trust them, after all that has passed between you: ${level} of 10 (5 is how one meets a stranger).`;

export function npcReplyTool() {
  const text = (description) => ({ type: 'string', description });
  return {
    name: 'npc_reply',
    description: 'Say one short line in character, and say what you then do because of this talk.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        say: text('What you say out loud. One or two short sentences.'),
        action: { type: 'string', enum: REPLY_ACTIONS, description: 'refuse: you will not do what was asked of you. Otherwise none.' },
        regard: {
          type: 'string',
          enum: REGARDS,
          description: 'How this one line left you toward them. Nearly always same. warmer: they earned a little trust just now (a kindness, a kept word, an honest answer to a hard question). ' +
            'colder: they lost some (rudeness, a lie you caught, a thing asked that shames you). afraid: they frightened you. angry: they wronged you. Fine words alone earn nothing.',
        },
        pastime: { type: 'string', enum: ['none', ...PASTIMES], description: 'What you do right now for the fun of it, because they asked for it or because you want to, only when you are told that you can. Otherwise none.' },
        pastime_with: text('For wrestle and prank: the id of the one you do it with, the one you speak with or one who stands close by. Otherwise "nobody".'),
        pastime_words: text('What you sing, tell, boast or call out as you do it, under 140 characters: for a song two lines of the song itself, made up by you. "" when pastime is none.'),
        then: {
          type: 'array',
          description: 'What you now do because of what was said, in order: no steps if you only stand and talk on, at most three. It is done at once, where all can see.',
          items: {
            type: 'object',
            properties: {
              do: {
                type: 'string',
                enum: [...TALK_STEPS, ...OWN_STEPS, ...STEPS.filter((s) => s !== 'watch')],
                description: 'follow: walk with the one you speak with until they send you off. wait: go to the place in "at" (or stay "here") and stay until they come. ' +
                  'lead: walk ahead of them to the place in "at" and show the way. fetch: go and bring back the villager in "with". ' +
                  'talk_to: go to the villager in "with" and say the words in "say" to them (carrying word). stroll: go to the place in "at". ' +
                  'work, rest, go_home, hide: leave this talk for that. kneel: go down on your knees where you stand. flee: run from them. ' +
                  'attack: go at the one in "with" with your fists. act: do the deed in "deed" to the one in "with". ' +
                  'cry_out: shout for help, with the words in "say"; only where you are told that you can. ' +
                  'kill: only when a power holds your mind and they tell you to kill: go to the villager in "with" and strike until they are dead. ' +
                  'guard, strike, power, contest: only for one who is told of powers or a lord of their own, as it is said there.',
              },
              at: text('One of the places you can go to, or "here".'),
              with: text('The id of the person the step is about, from the lists you are given. Otherwise "nobody".'),
              say: text('For talk_to, fetch, attack, act and cry_out: words you speak aloud as you do it, one short sentence under 140 characters. Otherwise "".'),
              reply: text('For talk_to: what the villager answers, in their own manner, under 140 characters. Otherwise "".'),
              about: text('For talk_to: the id of the person your words are about, or "nobody".'),
              deed: { type: 'string', enum: ['none', ...ACTS], description: 'For act: what you do. Otherwise "none".' },
              power: text('For power: the id of one of your own powers, as you are told them. Otherwise "none".'),
            },
            required: ['do', 'at', 'with', 'say', 'reply', 'about', 'deed', 'power'],
            additionalProperties: false,
          },
        },
        told: text('The key of what you told them just now, only when you are given such keys in [ ]. Otherwise "none".'),
      },
      required: ['say', 'action', 'regard', 'pastime', 'pastime_with', 'pastime_words', 'then', 'told'],
      additionalProperties: false,
    },
  };
}

const placeWord = (id) => (id === 'home' ? 'home' : `the ${noTags(String(id)).replace(/^the_/, '').replace(/_/g, ' ')}`);

// What stands in the talk in place of the old "Allowed targets" line.
// who: the id of the one spoken with. folk: [{id, name}] the villagers one can name in a step.
export function planLines({ scene, playerId, who, folk = [] }) {
  const idFor = (id) => (id === playerId ? NEWCOMER : id);
  const near = scene.people.filter((id) => id !== who).map((id) => {
    if (id === playerId) return `${NEWCOMER} (the newcomer)`;
    if (isGuest(id)) return `${id} (${presenceOf(id)})`;
    const p = folk.find((x) => x.id === id);
    return p ? `${id} (${noTags(p.name)})` : null;
  }).filter(Boolean);
  const far = folk.filter((p) => !scene.people.includes(p.id)).slice(0, 40).map((p) => `${p.id} (${noTags(p.name)})`);
  return [
    `Places you can go to: ${scene.places.join(', ') || '(none)'}`,
    `The one you are speaking with has the id "${idFor(who)}".`,
    `Others standing close by: ${near.join(', ') || '(nobody)'}`,
    ...(far.length ? [`Villagers elsewhere, whom you can fetch or carry word to: ${far.join(', ')}`] : []),
    'WHAT YOU DO. Your words and your deeds are one. What you now do because of this talk goes in "then", and it is done at once.',
    '- If you say that you go somewhere, wait, come along, show the way, fetch somebody, carry word, kneel, leave, help, give or strike, the step for it is in "then".',
    '- If they ask you to wait for them or to meet them at a place and you agree, the step is "wait" with that place, not "stroll": you go there and stay until they come.',
    '- If no step for it is in "then", you do not say that you do it: you say that you will not, or cannot, or that you will think on it.',
    '- A small and harmless thing, asked by somebody you have no cause to fear, hate or mistrust, you mostly do, as people do for each other. ' +
      'What would shame you, endanger you, cost you dear or harm another you weigh against who is asking and what you hold them to be. Nobody talks you into what you would never do.',
    '- If you refuse, the action is "refuse" and "then" is empty, unless you walk away from them (go_home, work, flee) or answer with your hands.',
    '- Most answers in a talk need no step at all: then "then" is empty and you stand and talk on.',
    ...(scene.pastimes && !scene.bound ? ['- You can also sing, dance, tell a tale, boast, wrestle for sport or play a harmless trick on somebody: that goes in "pastime" (sing, dance, tale, boast, wrestle or prank), ' +
      'and "pastime_words" is what you sing or call out as you do it. When they ask you for a song, a dance, a tale or a bout and you do not refuse, "pastime" is that in the same answer: ' +
      'to say "here is a little one" with "pastime" none is to stand there mute. ' +
      'You wrestle or tease the one you speak with, or one of those standing close by, whoever it is about: "pastime_with" is the id of that one. ' +
      `Somebody who is not close by you cannot wrestle now, and then you say so.${isGod(who) ? ' But no mortal and no other lays hands on the god you speak with: dared to a bout by that god you do NOT say that you will wrestle. You laugh it off, beg off, or paint for them how badly it would have gone for them ("pastime" is boast): as people talk, never by announcing that you will boast.' : ''}`] : []),
    ...(scene.bound ? ['- Held as your mind is: if they tell you to kill somebody, the step is "kill" with that villager in "with" (one of the villagers listed here). ' +
      'If they tell you to hurt somebody without killing, it is "attack". Whatever else they tell you, you choose the step that does it.'] : []),
    ...(scene.cries && !scene.bound ? ['- You can cry out for help (the step "cry_out"): everybody within hearing hears it and those who dare come running. ' +
      'It is for real fear or real wrong, when they threaten you, lay hands on you or will not leave you be. Nobody cries out over hard words alone.'] : []),
  ];
}

// The answer of a talk with a plan, made safe.
export function sanitizeTalk(input, { scene, playerId, who, listeners, known, own = NOTHING, lord = false }) {
  const empty = { say: '', action: 'none', target: null, then: [], regard: 'same' };
  if (!isPlainObject(input)) return empty;
  const action = REPLY_ACTIONS.includes(input.action) ? input.action : 'none';
  if (action === 'safety_break') return { ...empty, say: SAFETY_MESSAGE, action };
  // (a bout or a trick is with the one they name, who must stand close by, or else with the one spoken with. One who refuses does not sing all the same)
  const fun = scene.pastimes && !scene.bound && action !== 'refuse';
  const named = PAIRED.includes(input.pastime) && typeof input.pastime_with === 'string' && !['', 'nobody'].includes(input.pastime_with) ? input.pastime_with : who;
  // (a yes to a bout with a god all the same: it stays at big words, and is not met with silence)
  if (fun && PAIRED.includes(input.pastime) && isGod(named)) input = { ...input, pastime: 'boast' };
  const then = cleanSteps(fun ? withPastime({ ...input, pastime_with: named }) : input.then, {
    scene: { ...scene, sees: [], people: scene.people.includes(who) ? scene.people : [...scene.people, who] },
    playerId, listeners, known, talk: { who }, own, lord,
  });
  if (scene.bound) return { say: speechOnly(input.say), action: 'none', target: null, then, regard: 'same' };
  return { say: speechOnly(input.say), action, target: null, then, regard: REGARDS.includes(input.regard) ? input.regard : 'same' };
}

// What one does for the fun of it, for whoever stands there.
const FUN_WORDS = { sing: 'sing', dance: 'dance', tale: 'tell a tale', boast: 'boast' };
const DEED_WORDS = {
  insult: 'insult', mock: 'mock', shove: 'shove', threaten: 'threaten', spit_on: 'spit on', throw_at: 'throw something at', help: 'help',
  give: 'give something to', feed: 'give food to', comfort: 'comfort', embrace: 'embrace', kiss: 'kiss',
  wrestle: 'wrestle with', prank: 'play a trick on',
};

// One step in plain words, as in "I would ...". Only keys and names: nothing that was said.
// asker: the one it was said to, who is "them" in these words.
export function stepWords(step, nameOf, asker = null) {
  const them = step.with && step.with !== asker ? nameOf(step.with) : 'them';
  const place = step.at ? placeWord(step.at) : null;
  switch (step.do) {
    case 'follow': return `go with ${them}`;
    case 'wait': return place ? `wait for ${them} at ${place}` : `wait here for ${them}`;
    case 'lead': return `show ${them} the way to ${place}`;
    case 'fetch': return `fetch ${them}`;
    case 'cry_out': return 'cry out for help';
    case 'kill': return `kill ${them}`;
    case 'guard': case 'strike': case 'power': case 'contest': return ownStepWords(step, them, place);
    case 'talk_to': return `carry word to ${them}`;
    case 'stroll': return place ? `go to ${place}` : 'walk off';
    case 'work': return 'go back to my work';
    case 'rest': return 'sit down and rest';
    case 'go_home': return 'go home';
    case 'hide': return 'hide';
    case 'kneel': return 'kneel';
    case 'flee': return 'run';
    case 'attack': return `go at ${them} with my fists`;
    case 'act': return FUN_WORDS[step.deed] || `${DEED_WORDS[step.deed] || 'do something to'} ${them}`;
    default: return null;
  }
}

export const planWords = (steps, nameOf, asker = null) => steps.map((s) => stepWords(s, nameOf, asker)).filter(Boolean).join(', then ');

// What is kept of a plan: keys only, so that it can outlive the talk it came from.
// (bound: the power that held their mind when they set out, kept with the first step)
export const keptSteps = (steps, bound = '') => steps.map((s, i) => ({ do: s.do, at: s.at || null, with: s.with || null, ...(s.deed ? { deed: s.deed } : {}), ...(s.power ? { power: s.power } : {}), ...(bound && i === 0 ? { bound } : {}) }));
export const boundOf = (steps) => (steps[0] && BOUNDS.includes(steps[0].bound) ? steps[0].bound : '');

export function readKept(text) {
  try {
    const steps = JSON.parse(text);
    return Array.isArray(steps) ? steps.filter(isPlainObject) : [];
  } catch { return []; }
}

// In a thought, while the errand lasts.
export function errandLines(errand, nameOf) {
  if (!errand) return [];
  const words = planWords(errand.steps, nameOf, errand.asker);
  if (!words) return [];
  if (boundOf(errand.steps)) {
    return [`A power holds your mind: ${nameOf(errand.asker)} has told you to ${words}, and you are about it now. You cannot turn from it until it is done, ` +
      'whatever you feel: your steps here are for afterwards.'];
  }
  return [
    `A little while ago you told ${nameOf(errand.asker)} that you would ${words}. You are about that now, and you mean to see it through: ` +
      'your steps here are for afterwards, unless something graver has happened in front of you.',
  ];
}

// How the villager remembers how it went. The backend's own words.
export function errandMemory(errand, state, nameOf) {
  const words = planWords(errand.steps, nameOf, errand.asker);
  if (!words) return null;
  const who = nameOf(errand.asker);
  // (done under a power that held their mind: it is remembered as that, and it weighs)
  if (boundOf(errand.steps)) {
    const killing = errand.steps.some((s) => s.do === 'kill');
    if (state === 'done') return { eventType: 'was_bound', mood: 'afraid', importance: killing ? 10 : 8, note: `My mind was taken hold of by ${who}, who made me ${words}. I did it. My own hands did it, and I could not stop them.` };
    return { eventType: 'was_bound', mood: 'afraid', importance: 7, note: `My mind was taken hold of by ${who}, who sent me to ${words}. It came to nothing, but I could not have stopped myself.` };
  }
  // (a cry for help is no word given: it is remembered as what it was, however the rest went)
  if (errand.steps.some((s) => s.do === 'cry_out')) return { eventType: 'cried_out', mood: 'afraid', importance: 6, note: `I cried out for help against ${who}, so that all could hear.` };
  if (state === 'done') return { eventType: 'kept_word', mood: 'calm', importance: 4, note: `I told ${who} that I would ${words}, and I did.` };
  if (state === 'broken') return { eventType: 'broke_word', mood: 'sad', importance: 5, note: `I told ${who} that I would ${words}, and it came to nothing.` };
  if (state === 'stood_up') return { eventType: 'stood_up', mood: 'betrayed', importance: 6, note: `I did as I told ${who} I would (${words}), and they never came.` };
  return null;
}

export function validateErrandReport(body) {
  const fail = (error) => ({ ok: false, error });
  if (!isPlainObject(body)) return fail('body must be an object');
  const { sessionId, playerId, errandId, state, gameDay } = body;
  if (!validateId(sessionId)) return fail('bad sessionId');
  if (!validateId(playerId)) return fail('bad playerId');
  if (!isInt(errandId, 1, Number.MAX_SAFE_INTEGER)) return fail('bad errandId');
  if (!ERRAND_STATES.includes(state)) return fail('bad state');
  if (!isInt(gameDay, 0, 10_000_000)) return fail('bad gameDay');
  return { ok: true, value: { sessionId, playerId, errandId, state, gameDay } };
}

// What an older game understands of a plan: the one action it can still carry out.
export function oldAction(reply) {
  if (reply.action !== 'none') return reply.action;
  const first = reply.then[0];
  if (first && (first.do === 'follow' || first.do === 'flee')) return first.do;
  return 'none';
}

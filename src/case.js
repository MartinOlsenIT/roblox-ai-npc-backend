// The night walker's case (2027-01-01): somebody in the village drinks blood at night, and a mortal player asks people what they
// saw, until they can name one before the thing.
//
// The game owns all of it: who it is, who saw what, what a proof is worth, and how each one at the thing stands. The AI only
// speaks. So what a villager knows comes here as keys with the game's own fixed sentences, and the answer says which ONE of them
// was told just now. Only then does the game write it in the player's book: nothing the AI makes up can become a clue.
//
// No database and no network in here: this file is the rules and the wording.

import { validateId, isInt, isPlainObject } from './lib.js';
import { ownWords } from './deeds.js';
import { VERDICTS, GATHER } from './gatherings.js';

export const CASE = { knows: 4, tip: 200, key: /^[a-z][a-z0-9_]{0,39}$/, proofs: 3, proof: 200, kept: 6 };
// Why one would rather not say it.
export const HOLDS = {
  '': '',
  afraid: 'you are afraid of what may hear you say it',
  ashamed: 'it shames you, or somebody you care for',
  trust: 'you do not trust this one enough yet',
};
export const TOLD_NONE = 'none';

// scene.case of a talk or a thought: { about, knows: [{ key, tip, hold }], secret, press }.
// undefined: no case is open. null: it is there, and wrong.
export function readCase(scene) {
  const c = isPlainObject(scene) ? scene.case : undefined;
  if (c === undefined || c === null) return undefined;
  if (!isPlainObject(c)) return null;
  const about = ownWords(c.about, CASE.tip);
  if (!about) return null;
  const list = c.knows === undefined ? [] : c.knows;
  if (!Array.isArray(list) || list.length > CASE.knows) return null;
  const knows = [];
  for (const k of list) {
    if (!isPlainObject(k) || typeof k.key !== 'string' || !CASE.key.test(k.key) || k.key === TOLD_NONE) return null;
    const tip = ownWords(k.tip, CASE.tip);
    if (!tip || knows.some((x) => x.key === k.key)) return null;
    // (a reason from a newer game is no reason here)
    knows.push({ key: k.key, tip, hold: typeof k.hold === 'string' && Object.hasOwn(HOLDS, k.hold) ? k.hold : '' });
  }
  return { about, knows, secret: c.secret === true, press: c.press === true };
}

// What the one spoken to is told. Right before the player's words.
export function caseLines(c) {
  if (!c) return [];
  const lines = [`WHAT HAS HAPPENED HERE: ${c.about} Everybody talks of it, and the one before you may be asking people what they saw.`];
  if (c.secret) {
    lines.push(
      'YOUR SECRET: it was you. You are of the blood, and nobody here knows it. You never admit it, never hint at it, and never let your words sound like a joke about it. ' +
      'Asked about that night, you lie calmly and simply, as one who has lied for many years, and you would gladly have them look at somebody else. You name no proof against anybody.',
    );
  }
  const free = c.knows.filter((k) => !k.hold);
  const held = c.knows.filter((k) => k.hold);
  if (free.length) {
    lines.push(c.secret ? 'What you say when you are asked where you were (it is a lie):' : 'What you yourself know of it:');
    lines.push(...free.map((k) => `- [${k.key}] ${k.tip}`));
  }
  if (held.length) {
    lines.push('What you know and do NOT say now. Asked about it, you let them see that there is something, and why it is hard to say, and no more than that:');
    lines.push(...held.map((k) => `- ${k.tip} (You keep it back: ${HOLDS[k.hold]}.)`));
  }
  if (!c.knows.length && !c.secret) lines.push('You yourself saw and heard nothing of it, and you say so if you are asked.');
  lines.push('You know no more of it than stands here. Never make up a sign, a time, a place or a name: asked for more, you say that you do not know. Only speak of it if they ask, or if it weighs on you.');
  if (free.length) {
    lines.push(
      `If they ask about it, you tell ONE of those marked with [ ] in this answer, whole, in your own words and with no detail added to it, and "told" is its key (${free.map((k) => k.key).join(' or ')}). If you told none of them, "told" is "${TOLD_NONE}".` +
      (c.press ? ' You have put them off long enough: if they ask, you say it now.' : ''),
    );
  } else {
    lines.push(`"told" is "${TOLD_NONE}".`);
  }
  return lines;
}

// Which one they told: only a key they were free to tell.
export function toldOf(input, c) {
  if (!c || !isPlainObject(input) || typeof input.told !== 'string') return null;
  const key = input.told.replace(/[[\]\s]/g, '');
  return c.knows.some((k) => k.key === key && !k.hold) ? key : null;
}

// In a thought. Only the hidden one is told anything: the others have it among what they remember.
export const caseThought = (c) => (c && c.secret ? [
  `WHAT HAS HAPPENED HERE: ${c.about} YOUR SECRET: it was you. You are of the blood, and nobody here knows it. You go about your day like anybody else, you let nobody see it in you, ` +
  'and nothing you say to others hints at it. You keep an eye on whoever asks too many questions.', '',
] : []);

// ---------------------------------------------------------------- the thing

export const ENDINGS = ['staked', 'banished', 'spared'];
const STANCES = ['against', 'for', 'none'];
const fail = (error) => ({ ok: false, error });
const ids = (body) => (!validateId(body.sessionId) ? 'bad sessionId' : !validateId(body.playerId) ? 'bad playerId'
  : !isInt(body.gameDay, 0, 10_000_000) ? 'bad gameDay' : null);

export function validateAccuse(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const wrong = ids(body);
  if (wrong) return fail(wrong);
  const { sessionId, playerId, gameDay, accused, proofs = [] } = body;
  if (!validateId(accused) || accused === playerId) return fail('bad accused');
  if (!Array.isArray(proofs) || proofs.length > CASE.proofs) return fail('bad proofs');
  const words = proofs.map((p) => ownWords(p, CASE.proof));
  if (words.some((w) => !w)) return fail('bad proofs');
  return { ok: true, value: { sessionId, playerId, gameDay, accused, proofs: words } };
}

export function validateJudged(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const wrong = ids(body);
  if (wrong) return fail(wrong);
  const { sessionId, playerId, gameDay, id, verdict, truth, stances } = body;
  if (!isInt(id, 1, Number.MAX_SAFE_INTEGER)) return fail('bad id');
  if (!VERDICTS.includes(verdict)) return fail('bad verdict');
  if (typeof truth !== 'boolean') return fail('bad truth');
  if (!isPlainObject(stances)) return fail('bad stances');
  const list = Object.entries(stances);
  if (list.length > GATHER.presentMax || !list.every(([who, s]) => validateId(who) && STANCES.includes(s))) return fail('bad stances');
  return { ok: true, value: { sessionId, playerId, gameDay, id, verdict, truth, stances: list } };
}

export function validateSentence(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const wrong = ids(body);
  if (wrong) return fail(wrong);
  const { sessionId, playerId, gameDay, id, ending, pardon } = body;
  if (!isInt(id, 1, Number.MAX_SAFE_INTEGER)) return fail('bad id');
  if (!ENDINGS.includes(ending)) return fail('bad ending');
  const freed = pardon === undefined || pardon === null ? [] : pardon;
  if (!Array.isArray(freed) || freed.length > CASE.kept || !freed.every(validateId)) return fail('bad pardon');
  return { ok: true, value: { sessionId, playerId, gameDay, id, ending, pardon: [...new Set(freed)] } };
}

export const toAccusation = (r) => {
  let proofs = [];
  try { proofs = JSON.parse(r.proofs); } catch { /* none */ }
  return { id: r.gathering_id, accused: r.accused, accuser: r.accuser, proofs: Array.isArray(proofs) ? proofs : [], verdict: r.verdict, truth: r.truth === 1, ending: r.ending };
};

// What those at the thing are told while it lasts and after. a: toAccusation; g: the gathering. npcId: the one who thinks.
export function accusationLines(a, g, { npcId, nameOf, there, today }) {
  const who = nameOf(a.accused);
  const by = nameOf(a.accuser);
  const proofs = a.proofs.length ? ` What ${by} lays before the thing: ${a.proofs.join(' ')}` : '';
  if (g.state === 'called') {
    if (npcId === a.accused) {
      return [there
        ? `You stand before the thing. ${by} says before everybody that YOU are of the night folk, and that it is you who drinks blood here at night.${proofs} ` +
          'Everybody looks at you. Say out loud what you have to say for yourself (talk_to one who stands close by; your words are heard by all). Nobody strikes anybody at the thing, and you do not run from it.'
        : `A thing has been called: ${by} accuses YOU of being of the night folk. You are to stand before them all.`, ''];
    }
    return [there
      ? `You are at the thing. ${by} accuses ${who} of being of the night folk, the one who drinks blood here at night.${proofs} ` +
        'Say out loud what you think of it, and what you saw yourself if you saw anything (talk_to one who stands close by; your words are heard by all). Nobody strikes anybody at the thing. They will judge by the proofs, and by what each of them knows of the accused.'
      : `A thing has been called: ${by} accuses ${who} of being of the night folk. People are on their way, and it is what everybody talks about.`, ''];
  }
  if (!VERDICTS.includes(g.verdict) || today - g.gameDay > GATHER.told) return [];
  const when = today === g.gameDay ? 'today' : `on day ${g.gameDay}`;
  const guilty = g.verdict === 'outlawed';
  if (npcId === a.accused) {
    return [guilty
      ? `The thing met ${when} and outlawed you as one of the night folk, on the word of ${by}. Nobody here owes you roof, food or greeting, and anybody may kill you and answer to nobody. You keep away from people, hide, or get out of the village (hide, flee).`
      : `${by} accused you before the thing ${when} of being of the night folk, and the thing would not have it. You are free, and people still look at you twice. You do not forget who said it.`, ''];
  }
  if (!guilty) return [`The thing met ${when}: ${by} accused ${who} of being of the night folk, and the proofs did not hold. ${who} is free. Whoever drinks at night is still among you, as far as you know.`, ''];
  if (a.truth) return [`The thing met ${when} and judged ${who}, on the word of ${by}; and there, before all eyes, ${who} showed what they were: one of the night folk, who had lived among you.${ENDING_WORDS[a.ending] ? ` ${ENDING_WORDS[a.ending]}` : ''}`, ''];
  return [`The thing met ${when} and outlawed ${who} as one of the night folk, on the word of ${by}. Nobody here owes them roof, food or greeting any longer.`, ''];
}
const ENDING_WORDS = {
  staked: 'A stake was driven through their heart, and it is over.',
  banished: 'They were driven out of the valley, and told never to come back.',
  spared: 'Their life was spared.',
};

// What each one who stood there keeps of it: [{ about, mood, importance, note }].
export function judgedMemories({ who, by, accused, accuser, verdict, truth, stance }) {
  const guilty = verdict === 'outlawed';
  const mine = stance === 'against' ? 'I held against them.' : stance === 'for' ? 'I stood up for them.' : 'I said nothing either way.';
  if (guilty && truth) {
    return [
      { about: accused, mood: 'afraid', importance: 9, note: `I was at the thing where ${who} was judged, and saw with my own eyes that they were of the night folk. ${mine}` },
      { about: accuser, mood: 'grateful', importance: 8, note: `It was ${by} who asked us all what we had seen, and found out the one who drank our blood at night.` },
    ];
  }
  if (guilty) {
    return [
      { about: accused, mood: stance === 'for' ? 'sad' : 'suspicious', importance: 8, note: `I was at the thing where ${who} was outlawed as one of the night folk. ${mine}` },
      ...(stance === 'for' ? [{ about: accuser, mood: 'angry', importance: 7, note: `${by} had ${who} outlawed, and I do not believe that it was ${who}.` }] : []),
    ];
  }
  return [
    { about: accused, mood: 'calm', importance: 5, note: `I was at the thing where ${who} was accused of being of the night folk, and went free. ${mine}` },
    { about: accuser, mood: stance === 'for' ? 'angry' : stance === 'against' ? 'curious' : 'suspicious', importance: stance === 'for' ? 7 : 4, note: `${by} accused ${who} before the thing and could not prove it.` },
  ];
}

// What the accused keeps: of the thing, and of being cleared of a wrong verdict later.
export const accusedKeeps = ({ by, verdict }) => (verdict === 'outlawed'
  ? { mood: 'afraid', importance: 10, note: `I stood before the thing, and on the word of ${by} it outlawed me as one of the night folk.` }
  : { mood: 'angry', importance: 8, note: `${by} accused me before the whole thing of being of the night folk. I was let go, and I do not forget it.` });
export const pardonKeeps = ({ by }) => ({
  mood: 'betrayed', importance: 9, note: `I was outlawed for nothing, on the word of ${by}. The true one has been found now, and I am inside the law again.`,
});

export function judgedNews({ who, by, verdict, truth }) {
  if (verdict === 'outlawed' && truth) return { kind: 'uproar', title: `${who} was of the night folk`, text: `${by} accused ${who} before the thing, and before all eyes ${who} showed what they were: one of the night folk.`, weight: 9 };
  if (verdict === 'outlawed') return { kind: 'uproar', title: `The thing outlaws ${who}`, text: `The thing met and outlawed ${who} as one of the night folk, on the word of ${by}.`, weight: 8 };
  return { kind: 'other', title: `The thing lets ${who} go`, text: `${by} accused ${who} of being of the night folk, and the proofs did not hold.`, weight: 6 };
}

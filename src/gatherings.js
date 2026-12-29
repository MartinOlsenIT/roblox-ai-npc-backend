// When the village comes together: a burial, a feast, the thing.
//
// The backend calls a gathering when there is cause: somebody was buried, the
// village has taken somebody to its heart, or it has turned against the newcomer
// and wants them judged. The game sees it in the answer to a thought, brings the
// villagers together, and says afterwards who was there. The thing's verdict is
// then reckoned from what those who stood there remember of the accused: nobody
// votes by a throw of dice, and nobody votes against their own eyes.
//
// No database and no network in here: this file is the rules and the wording.

import { isGuest, isPlainObject, validateId, isInt } from './lib.js';

export const GATHER_KINDS = ['burial', 'feast', 'thing'];
export const VERDICTS = ['outlawed', 'fined', 'cleared'];
export const GATHER = {
  again: { thing: 3, feast: 5 },   // game days before the same one is feasted or judged again
  open: 1,                         // a gathering that was called and never held is dropped after this many days
  told: 4,                         // a verdict is on everybody's mind for this many days
  presentMax: 40,
};

// What there is cause for now. gone: [{ npcId, gameDay }] (the buried); past: gatherings, newest first.
// lastWrong: when the newest wrong was seen (ms), at: when a gathering was called (ms).
// Returns { kind, about } or null. One at a time: the caller asks only when none is open.
// killer: a villager who has killed and is not yet judged (feuds.js). That comes before the newcomer's case.
export function gatheringDue({ standing, visitor, today, gone = [], past = [], lastWrong = null, killer = null }) {
  const held = (kind, about, days) => past.some((g) => g.kind === kind && g.about === about && today - g.gameDay < days);
  const grave = gone.find((d) => today - d.gameDay <= 1 && d.gameDay <= today && !past.some((g) => g.kind === 'burial' && g.about === d.npcId));
  if (grave) return { kind: 'burial', about: grave.npcId };
  if (killer) return { kind: 'thing', about: killer };
  if (!standing || !visitor) return null;
  // A god is not summoned before the thing. The old men from the road are strangers like any other.
  // One the thing has judged is not judged again for the same old deeds: only for a wrong done since. (The verdict itself keeps them hated.)
  const judged = past.find((g) => g.kind === 'thing' && g.about === visitor && g.state === 'over' && g.verdict);
  const fresh = !judged || Number(lastWrong) > Number(judged.at || 0);
  if (standing.word === 'hated' && fresh && !(isGuest(visitor) && visitor !== 'wanderer' && visitor !== 'rig') && !held('thing', visitor, GATHER.again.thing)) {
    return { kind: 'thing', about: visitor };
  }
  if (standing.word === 'loved' && !held('feast', visitor, GATHER.again.feast)) return { kind: 'feast', about: visitor };
  return null;
}

// How one villager stands to the accused, from their own memories and beliefs. rows: [{ mood, weight }].
const AGAINST = ['angry', 'betrayed', 'afraid'];
const FOR = ['grateful', 'happy', 'loyal'];
export function stanceOf(rows) {
  let against = 0;
  let forThem = 0;
  for (const r of rows) {
    if (AGAINST.includes(r.mood)) against += Number(r.weight) || 0;
    else if (FOR.includes(r.mood)) forThem += Number(r.weight) || 0;
    else if (r.mood === 'suspicious') against += (Number(r.weight) || 0) / 2;
  }
  if (against === forThem) return 'none';
  return against > forThem ? 'against' : 'for';
}

// stances: one for each who stood there. Outlawry needs many voices and few against it.
export function verdictOf(stances) {
  const against = stances.filter((s) => s === 'against').length;
  const forThem = stances.filter((s) => s === 'for').length;
  let verdict = 'cleared';
  if (against >= 3 && against >= forThem * 2 && against * 2 >= stances.length) verdict = 'outlawed';
  else if (against > forThem) verdict = 'fined';
  return { verdict, against, for: forThem };
}

// What a villager is told. g: { kind, about, gameDay, state, verdict }; who: the name they use; there: they stand in it now.
// why: what they are judged for, in the game's own words (a killing); otherwise what they have done here.
export function gatherLines(g, { who, there, today, why = 'for what they have done here' }) {
  if (!g) return [];
  if (g.state === 'called') {
    if (g.kind === 'thing') {
      return there ? [
        `You are at the thing. The village has come together to judge ${who} ${why}, and you stand among the others.`,
        'This is the place for it: say out loud what you saw with your own eyes and what you think should be done (talk_to one who stands close by; ' +
        'your words are heard by all). One who saw nothing says so, or holds their peace. Nobody strikes anybody at the thing. ' +
        'The verdict will be what most of those who stand here hold: outlawry, amends, or no guilt.', '',
      ] : [`A thing has been called: the village is to meet and judge ${who} ${why}. People are on their way, and it is what everybody talks about.`, ''];
    }
    if (g.kind === 'burial') {
      return there ? [
        `You stand with the others to see ${who} off, who is dead and in the ground. People are quiet. One or two say a word about the dead, what they were like, what is owed them; ` +
        'somebody may call on the gods for them. You say what one like you would say over the dead, or you say nothing and stand there. ' +
        'This hour belongs to the dead: whatever else weighs on you waits, and your mood is grief or quiet respect, unless you bore them a grudge.', '',
      ] : [`${who} is in the ground, and people are gathering to see them off.`, ''];
    }
    return there ? [
      `You are at a feast the village is holding in honour of ${who}. There is ale and food, and people are loud and glad. ` +
      'You drink, you talk with those beside you, you may raise a horn to the one who is honoured, and old quarrels rest for the evening, mostly.', '',
    ] : [`The village is holding a feast in honour of ${who}, and people are making their way there.`, ''];
  }
  if (g.kind !== 'thing' || !VERDICTS.includes(g.verdict) || today - g.gameDay > GATHER.told) return [];
  const when = today === g.gameDay ? 'today' : `on day ${g.gameDay}`;
  if (g.verdict === 'outlawed') {
    return [`The thing met ${when} and outlawed ${who}. Nobody here owes them roof, food or greeting any longer, and anybody may drive them off. ` +
      'You hold to the thing\'s word like everybody else, unless your own heart says otherwise and you dare to show it.', ''];
  }
  if (g.verdict === 'fined') {
    return [`The thing met ${when} and found against ${who}: they are to make amends to those they wronged (a gift, work, or silver). ` +
      'Until they have, people are short with them; once they have, the matter is over.', ''];
  }
  return [`The thing met ${when} and found no guilt in ${who}. The matter is settled, and it is bad form to bring it up again.`, ''];
}

// What each one who was there keeps of it: { mood, importance, note } for a memory about the one it was held for.
export function gatherMemory(g, { who, verdict, stance }) {
  if (g.kind === 'burial') return { mood: 'sad', importance: 6, note: `I stood with the others when ${who} was seen off, dead and in the ground.` };
  if (g.kind === 'feast') return { mood: 'happy', importance: 5, note: `The village held a feast in honour of ${who}, and I was there.` };
  const mine = stance === 'against' ? 'I was among those who held against them.' : stance === 'for' ? 'I was among those who stood up for them.' : 'I had nothing to say against them myself.';
  if (verdict === 'outlawed') return { mood: stance === 'for' ? 'sad' : stance === 'against' ? 'angry' : 'suspicious', importance: 8, note: `I was at the thing where ${who} was outlawed. ${mine}` };
  if (verdict === 'fined') return { mood: 'suspicious', importance: 6, note: `I was at the thing where ${who} was told to make amends. ${mine}` };
  return { mood: 'calm', importance: 5, note: `I was at the thing where ${who} was cleared. ${mine}` };
}

// The news of it, for those who were not there. { kind, title, text, weight } or null.
export function gatherNews(g, { who, verdict }) {
  const Who = who.charAt(0).toUpperCase() + who.slice(1);
  if (g.kind === 'burial') return { kind: 'death', title: `${Who} is buried`, text: `${Who} was laid in the ground, and the village came together to see them off.`, weight: 5 };
  if (g.kind === 'feast') return { kind: 'feast', title: `A feast for ${who}`, text: `The village held a feast in honour of ${who}.`, weight: 5 };
  if (verdict === 'outlawed') return { kind: 'uproar', title: `The thing outlaws ${who}`, text: `The thing met and outlawed ${who}: nobody owes them roof, food or greeting.`, weight: 8 };
  if (verdict === 'fined') return { kind: 'uproar', title: `The thing finds against ${who}`, text: `The thing met and told ${who} to make amends to those they wronged.`, weight: 6 };
  return { kind: 'other', title: `The thing clears ${who}`, text: `The thing met and found no guilt in ${who}.`, weight: 5 };
}

const fail = (error) => ({ ok: false, error });
export function validateGatheringRequest(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const { sessionId, playerId, id, present, gameDay } = body;
  if (!validateId(sessionId)) return fail('bad sessionId');
  if (!validateId(playerId)) return fail('bad playerId');
  if (!isInt(id, 1, Number.MAX_SAFE_INTEGER)) return fail('bad id');
  if (!isInt(gameDay, 0, 10_000_000)) return fail('bad gameDay');
  if (!Array.isArray(present) || present.length > GATHER.presentMax || !present.every(validateId)) return fail('bad present');
  return { ok: true, value: { sessionId, playerId, id, gameDay, present: [...new Set(present)] } };
}

export const toGathering = (r) => ({ id: r.id, kind: r.kind, about: r.about, gameDay: r.game_day, at: r.created_at, state: r.state, verdict: r.verdict || '' });

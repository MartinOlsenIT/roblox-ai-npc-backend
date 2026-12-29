// What the village as a whole makes of the one from outside: the newcomer, or a
// god who walks among them.
//
// Nothing new is stored for it. Every villager already keeps memories of what
// they saw that one do and how it left them feeling, and beliefs settled in the
// night. Added up over the village, those are a reputation: loved, feared, held
// in awe, or hated. Everybody is told how the talk goes, so that also one who saw
// nothing knows whom the village has turned against, and whom it brings gifts.
//
// The reckoning and the wording, and at the end the questions to the database.

import { isGod } from './lib.js';
import { freshKept, keepStatement } from './common.js';

export const REPUTE = {
  days: 10,          // what was done longer ago than this is no longer talked about
  minPeople: 2,      // one villager's view is not the village's
  minWeight: 12,     // below this nobody talks about them yet
  strong: 40,        // from here it is the whole village's settled view
  belief: 8,         // a belief settled in the night weighs as much as a heavy memory
};

const LOVE = ['grateful', 'happy', 'loyal'];
const FEAR = ['afraid'];
const HATE = ['angry', 'betrayed'];
const WARY = ['suspicious'];

// memoryRows: [{ mood, weight, people }] over the whole village; beliefRows: [{ mood, n }].
// Returns { word, love, fear, hate } or null when there is no talk of them yet.
// word: 'loved' | 'liked' | 'awe' | 'feared' | 'dreaded' | 'ill' | 'hated'.
export function standingOf(memoryRows = [], beliefRows = []) {
  const sum = { love: 0, fear: 0, hate: 0 };
  let people = 0;
  const add = (mood, weight) => {
    if (LOVE.includes(mood)) sum.love += weight;
    else if (FEAR.includes(mood)) sum.fear += weight;
    else if (HATE.includes(mood)) sum.hate += weight;
    else if (WARY.includes(mood)) sum.hate += weight / 2;
  };
  for (const r of memoryRows) {
    add(r.mood, Number(r.weight) || 0);
    people = Math.max(people, Number(r.people) || 0);
  }
  for (const r of beliefRows) {
    add(r.mood, (Number(r.n) || 0) * REPUTE.belief);
    people = Math.max(people, Number(r.n) || 0);
  }
  const { love, fear, hate } = sum;
  const total = love + fear + hate;
  if (people < REPUTE.minPeople || total < REPUTE.minWeight) return null;
  const strong = Math.max(love, fear, hate) >= REPUTE.strong;
  let word;
  if (hate > love && hate >= fear) word = strong ? 'hated' : 'ill';
  else if (love >= total * 0.35 && fear >= total * 0.35) word = 'awe';
  else if (fear > love) word = strong ? 'dreaded' : 'feared';
  else word = strong ? 'loved' : 'liked';
  return { word, love: Math.round(love), fear: Math.round(fear), hate: Math.round(hate) };
}

const TALK = {
  ill: (who) => `People here have begun to speak ill of ${who}: several have seen them do wrong, and it is talked about at the well.`,
  hated: (who) => `The village has turned against ${who}. People speak of them with anger, some say they must answer for it at the thing or be driven out, and nobody wants to be seen doing them a kindness.`,
  feared: (who) => `People here are afraid of ${who}: voices drop when they come near, and children are called in.`,
  dreaded: (who) => `The village lives in dread of ${who}. Voices drop, doors are barred, and people give way at once or bring small gifts, only to keep them mild.`,
  awe: (who) => `The village holds ${who} in awe, loved and feared at once: people bring gifts, ask favours, and take great care not to anger them.`,
  liked: (who) => `People here think well of ${who}: several have seen them do good, and they get a friendly word.`,
  loved: (who) => `The village has taken ${who} to its heart: people greet them gladly, speak up for them, and share food and drink with them.`,
};

// The lines for a thought or a talk. who: the name this villager uses; id: who it is.
// here: they stand in sight right now; crowd: how many other villagers are close by; acts: the game can show deeds.
// (once the thing has outlawed them, nobody says any longer that they must answer at the thing)
const OUTLAWED = (who) => `The thing has outlawed ${who}: nobody owes them roof, food or greeting. People speak of them with anger, and nobody wants to be seen doing them a kindness.`;

export function reputeLines(standing, { who, id, here = false, crowd = 0, acts = false, talk = false, outlawed = false }) {
  if (!standing) return [];
  const god = isGod(id);
  const lines = [
    `How ${who} stands in the village: ${outlawed && standing.word === 'hated' ? OUTLAWED(who) : TALK[standing.word](who)}`,
    'That is the talk, and you have heard it like everybody else. What you have seen with your own eyes, and what you hold true yourself, weighs more with you than talk.',
  ];
  const bad = standing.word === 'hated' || standing.word === 'ill';
  if (bad && god) {
    lines.push('Nobody raises a hand against a god. Ill will against one shows as turned backs, silence, no gifts, and prayers to other gods.');
  } else if (!talk && here && standing.word === 'hated' && crowd >= 2) {
    lines.push(
      'They are here now, alone among several of you. People who would not dare by themselves now shout at them to leave, threaten them or ' +
      `throw something${acts ? ' (act, with the deed threaten or throw_at)' : ''}, and the hot-tempered go at them (attack). The timid keep well back. You do what one like you would do in such a crowd.`,
    );
  } else if (!talk && here && acts && (['dreaded', 'awe'].includes(standing.word) || (god && standing.word === 'feared'))) {
    lines.push('One who fears them or stands in awe of them may bring them something to keep their favour (act, with the deed give or feed), if they are close by.');
  } else if (!talk && here && acts && standing.word === 'loved') {
    lines.push('You may bring them something or do them a good turn (act, with the deed give, feed or help), if they are close by and you feel like it.');
  }
  return [...lines, ''];
}

// The two questions to the database: how the village's memories of them feel, and its settled beliefs.
export function reputeStatements(env, sessionId, id, today) {
  return [
    env.DB.prepare(
      `SELECT mood, SUM(importance) AS weight, COUNT(DISTINCT npc_id) AS people FROM memories
       WHERE session_id = ? AND about = ? AND game_day >= ? GROUP BY mood`,
    ).bind(sessionId, id, today - REPUTE.days),
    env.DB.prepare('SELECT mood, COUNT(*) AS n FROM beliefs WHERE session_id = ? AND about = ? GROUP BY mood').bind(sessionId, id),
  ];
}

// The village's view of one from outside, as a thought or a talk needs it: { day, memoryRows, beliefRows, wrong }.
// Adding it up means reading every memory anybody has of them these last days, so it is done at most once in
// KEPT_SECONDS (common.js) and on a new game day, and kept in between. keptRow: what keptStatement(viewKey(id)) gave.
// wrong: when the newest wrong anybody saw them do was seen (ms), or null. One who has been judged is not judged again
// for the same old deeds, and only one the village hates is called before the thing, so it is asked only then.
export const viewKey = (id) => `view:${id}`;
export async function villageView(env, sessionId, id, today, keptRow) {
  const kept = freshKept(env, keptRow);
  if (kept && kept.day === today) return kept;
  const [memoryRows, beliefRows] = (await env.DB.batch(reputeStatements(env, sessionId, id, today))).map((r) => r.results);
  const standing = standingOf(memoryRows, beliefRows);
  let wrong = null;
  if (standing && standing.word === 'hated') {
    const row = await env.DB.prepare(
      `SELECT created_at FROM memories WHERE session_id = ? AND about = ?
       AND event_type IN ('saw_deed', 'done_to_me') AND mood IN ('angry', 'betrayed', 'afraid', 'suspicious')
       ORDER BY game_day DESC, id DESC LIMIT 1`,
    ).bind(sessionId, id).first();
    wrong = row ? row.created_at : null;
  }
  const view = { day: today, memoryRows, beliefRows, wrong };
  await keepStatement(env, sessionId, viewKey(id), view).run();
  return view;
}

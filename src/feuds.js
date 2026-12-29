// Murder and blood feud: when a villager's own hatred of another is the killing
// kind, what holds their hand, and whom the thing is to judge for a killing.
//
// Nothing here is thrown by dice, and nothing comes from what anybody typed or
// from what the AI wrote: only memories the game itself made count (a wrong done
// to them, their kin killed), and the game's own word of who killed whom. The AI
// chooses whether to go at somebody. This file says whether that can kill.
//
// Times are real time (ms), not game days: the game's day count starts over
// with each server, and a feud must not.
//
// No database and no network in here: this file is the rules and the wording.

import { VERDICTS } from './gatherings.js';

const GAME_DAY_MS = 25 * 60 * 1000;
export const HATE = {
  heavy: 7,                   // a wrong lighter than this is never cause to kill
  one: 10,                    // one wrong this heavy is enough (their kin was killed, and the village knows by whom)
  sum: 24,                    // or heavy wrongs that add up to this
  lullMs: GAME_DAY_MS,        // after a villager has killed, nobody else kills for a game day: the village is on its guard
  openMs: 10 * GAME_DAY_MS,   // a killing older than this is no longer brought before the thing
  againMs: 3 * GAME_DAY_MS,   // a thing that was called and never met is called again after this long
};
const HOT = ['angry', 'betrayed'];
const WARM = ['grateful', 'loyal'];

// A row of the dead as a thought reads them (the gone, with how they died where the game has said so).
export const toDead = (r) => ({ npcId: r.npc_id, how: r.how || '', killer: r.killer || '', at: Number(r.died_at) || 0 });

const judgedThing = (g, id) => g.kind === 'thing' && g.about === id && g.state === 'over' && VERDICTS.includes(g.verdict);

// The thing's last word on them stands: an outlaw is outside the law, and whoever kills one answers to nobody.
export function isOutlaw(past, id) {
  const last = past.find((g) => judgedThing(g, id));
  return Boolean(last && last.verdict === 'outlawed');
}

// The killings by a living villager that the thing has not yet judged, newest first: [{ killer, victim, at }].
// dead: toDead rows. past: gatherings, newest first. living: ids of the villagers who live.
export function openKillings({ dead, past, living, now }) {
  return dead
    .filter((d) => d.how === 'killed' && living.includes(d.killer) && now - d.at <= HATE.openMs)
    // (to kill an outlaw is no crime)
    .filter((d) => !past.some((g) => judgedThing(g, d.npcId) && g.verdict === 'outlawed' && g.at < d.at))
    .filter((d) => !past.some((g) => judgedThing(g, d.killer) && g.at > d.at))
    .sort((a, b) => b.at - a.at)
    .map((d) => ({ killer: d.killer, victim: d.npcId, at: d.at }));
}

// Whom the thing is to be called for now: { killer, victim, at } or null.
// (One that was called and never met, because nobody could come, is not called again at once.)
export function killingToJudge({ dead, past, living, now }) {
  const letGo = (k) => past.some((g) => g.kind === 'thing' && g.about === k.killer && g.state === 'over' && !g.verdict && g.at > k.at && now - g.at < HATE.againMs);
  return openKillings({ dead, past, living, now }).find((k) => !letGo(k)) || null;
}

// What this villager's own memories hold against the others who live.
// rows: their memory rows (source, about, mood, importance). self: their id.
// Returns { deadly: [id], held: { id: 'thing' | 'lull' } }.
// deadly: if they go at that one now, it is to kill. held: they hate that much, and something holds their hand.
export function feudOf({ rows, self, dead, past, living, now }) {
  // (one who is outlawed themselves has other things to think of, and kills nobody)
  if (isOutlaw(past, self)) return { deadly: [], held: {} };
  const hot = new Map();
  for (const r of rows) {
    if (r.source !== 'game' || r.about === self || !living.includes(r.about)) continue;
    const weight = Number(r.importance) || 0;
    if (weight < HATE.heavy) continue;
    const h = hot.get(r.about) || { sum: 0, most: 0 };
    if (HOT.includes(r.mood)) {
      h.sum += weight;
      h.most = Math.max(h.most, weight);
    } else if (WARM.includes(r.mood)) {
      h.sum -= weight;
    }
    hot.set(r.about, h);
  }
  const open = openKillings({ dead, past, living, now });
  const called = past.find((g) => g.kind === 'thing' && g.state === 'called');
  const lull = dead.some((d) => d.how === 'killed' && now - d.at < HATE.lullMs && (living.includes(d.killer) || dead.some((x) => x.npcId === d.killer)));
  const deadly = [];
  const held = {};
  for (const [id, h] of hot) {
    if (h.most < HATE.one && h.sum < HATE.sum) continue;
    // The law first: one who is to be judged is left to the thing.
    if ((called && called.about === id) || open.some((k) => k.killer === id)) held[id] = 'thing';
    else if (lull) held[id] = 'lull';
    else deadly.push(id);
  }
  return { deadly, held };
}
export const NO_FEUD = { deadly: [], held: {} };

// What the thinker is told about those within reach whom they hate that much. here: ids near or in sight.
export function feudLines(feud, { here, nameOf, past = [] }) {
  const lines = [];
  for (const id of feud.deadly) {
    if (!here.includes(id)) continue;
    const who = nameOf(id);
    lines.push(
      `Your hatred of ${who} is the killing kind: what they did to you and yours cannot be borne, and they are within reach now. ` +
      `If you go at them (attack, with: ${id}), it is with a weapon in your hand and to kill. ` +
      (isOutlaw(past, id)
        ? `${who} is an outlaw: whoever kills them answers to nobody. `
        : 'You know what follows: the thing will judge you for it, and their kin will hate you as you hate now. ') +
      'It is yours to choose, as one like you would: the rash strike now, the careful wait for a better hour, the meek let it lie.',
    );
  }
  for (const [id, why] of Object.entries(feud.held)) {
    if (!here.includes(id)) continue;
    const who = nameOf(id);
    lines.push(why === 'thing'
      ? `You hate ${who} enough to kill, and the thing has yet to judge them for the killing. Until it has spoken you hold your hand: to strike first would make you the guilty one. You may say to their face what you think of them.`
      : `You hate ${who} enough to kill. But blood has just been shed in the village and everybody is on their guard: not now.`);
  }
  return lines.length ? [...lines, ''] : [];
}

// The step that goes at one they hate that much is marked: the game then lets it kill, with a weapon. One in a plan at most.
export function markDeadly(steps, feud) {
  let marked = false;
  return steps.map((s) => {
    if (marked || s.do !== 'attack' || !feud.deadly.includes(s.with)) return s;
    marked = true;
    return { ...s, deadly: true };
  });
}

// What the one who was judged keeps of it (a villager; the newcomer is told by the game).
export function accusedMemory(verdict) {
  if (verdict === 'outlawed') {
    return { mood: 'afraid', importance: 10, note: 'I stood before the thing for the killing, and it outlawed me. Nobody here owes me roof, food or greeting, and anybody may kill me and answer to nobody.' };
  }
  if (verdict === 'fined') {
    return { mood: 'sad', importance: 8, note: 'I stood before the thing for the killing, and it told me to make amends to the kin of the dead. I have paid what was asked. In law the matter is over.' };
  }
  return { mood: 'calm', importance: 7, note: 'I stood before the thing for the killing, and it found no guilt in me.' };
}

// What the accused is told while it lasts and after. victim: the name of the dead, or ''.
export function accusedLines(g, { there, verdictFresh, victim }) {
  const of = victim ? ` of ${victim}` : '';
  if (g.state === 'called') {
    return there ? [
      `You stand before the thing: the village has come together to judge YOU for the killing${of}. Everybody looks at you. ` +
      'Say out loud what you have to say for yourself (talk_to one who stands close by; your words are heard by all): why you did it, or that you rue it, or nothing at all. ' +
      'Nobody strikes anybody at the thing, and you do not run from it. The verdict will be what most of those who stand here hold: outlawry, amends, or no guilt.', '',
    ] : [`A thing has been called to judge YOU for the killing${of}. People are on their way there, and you are to stand before them. It weighs on you more than anything else.`, ''];
  }
  if (!verdictFresh) return [];
  if (g.verdict === 'outlawed') {
    return ['The thing has outlawed you for the killing. Nobody here owes you roof, food or greeting, and anybody may kill you and answer to nobody. You keep away from people, hide, or get out of the village (hide, flee), unless you are too proud or too tired to run.', ''];
  }
  if (g.verdict === 'fined') return ['The thing found against you for the killing and told you to make amends to the kin of the dead, and you have. In law the matter is over, though you still feel their eyes on you.', ''];
  return ['The thing has judged you for the killing and found no guilt in you. The matter is settled.', ''];
}

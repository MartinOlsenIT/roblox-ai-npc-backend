// What the village as a whole makes of somebody: loved, feared, hated.
// The same reckoning as the backend's src/repute.js (standingOf), kept here too
// because the dashboard is a Worker of its own. A test holds the two together.
// memories: rows of the memories table; beliefs: rows of the beliefs table.

export const REPUTE = { days: 10, minPeople: 2, minWeight: 12, strong: 40, belief: 8 };
export const STANDING_WORDS = {
  loved: 'elska', liked: 'godt likt', awe: 'age: elska og frykta', feared: 'frykta', dreaded: 'skrekk', ill: 'dårleg omtala', hated: 'hata',
};
export function standingOf(memories, beliefs, id, today) {
  const sum = { love: 0, fear: 0, hate: 0 };
  const add = (mood, weight) => {
    if (['grateful', 'happy', 'loyal'].includes(mood)) sum.love += weight;
    else if (mood === 'afraid') sum.fear += weight;
    else if (['angry', 'betrayed'].includes(mood)) sum.hate += weight;
    else if (mood === 'suspicious') sum.hate += weight / 2;
  };
  const moods = new Map();
  for (const m of memories) {
    if (String(m.about) !== String(id) || m.game_day < today - REPUTE.days) continue;
    add(m.mood, Number(m.importance) || 0);
    if (!moods.has(m.mood)) moods.set(m.mood, new Set());
    moods.get(m.mood).add(m.npc_id);
  }
  let people = Math.max(0, ...[...moods.values()].map((s) => s.size));
  const held = new Map();
  for (const b of beliefs) {
    if (String(b.about) !== String(id)) continue;
    held.set(b.mood, (held.get(b.mood) || 0) + 1);
  }
  for (const [mood, n] of held) {
    add(mood, n * REPUTE.belief);
    people = Math.max(people, n);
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

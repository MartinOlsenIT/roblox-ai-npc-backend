// Whom each villager hates enough to kill, and what holds their hand.
// The same reckoning as the backend's src/feuds.js (feudOf), kept here too
// because the dashboard is a Worker of its own. A test holds the two together.
// rows: rows of the memories table for one villager. dead: [{ npcId, how, killer, at }].
// past: gatherings, newest first: [{ kind, about, state, verdict, at }]. living: ids. Times in ms.

const DAY_MS = 25 * 60 * 1000;
export const HATE = { heavy: 7, one: 10, sum: 24, lullMs: DAY_MS, openMs: 10 * DAY_MS };
const VERDICTS = ['outlawed', 'fined', 'cleared'];
const HOT = ['angry', 'betrayed'];
const WARM = ['grateful', 'loyal'];

const judged = (g, id) => g.kind === 'thing' && g.about === id && g.state === 'over' && VERDICTS.includes(g.verdict);
export function isOutlaw(past, id) {
  const last = past.find((g) => judged(g, id));
  return Boolean(last && last.verdict === 'outlawed');
}
function openKillings({ dead, past, living, now }) {
  return dead
    .filter((d) => d.how === 'killed' && living.includes(d.killer) && now - d.at <= HATE.openMs)
    .filter((d) => !past.some((g) => judged(g, d.npcId) && g.verdict === 'outlawed' && g.at < d.at))
    .filter((d) => !past.some((g) => judged(g, d.killer) && g.at > d.at));
}

// Returns [{ about, sum, most, state }]: state 'free' (may kill them when they meet), 'thing' or 'lull' (something holds their hand).
export function hatreds({ rows, self, dead, past, living, now }) {
  if (isOutlaw(past, self)) return [];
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
  const list = [];
  for (const [about, h] of hot) {
    if (h.most < HATE.one && h.sum < HATE.sum) continue;
    const state = (called && called.about === about) || open.some((k) => k.killer === about) ? 'thing' : lull ? 'lull' : 'free';
    list.push({ about, sum: h.sum, most: h.most, state });
  }
  return list;
}

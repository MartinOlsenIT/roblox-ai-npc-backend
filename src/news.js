// What has happened in the world, and how far the story has come. The game
// tells the backend; every villager then knows it when they think and talk,
// and the game can show the whole history to the player.
//
// The GAME writes these lines from its own fixed sentences. Nothing a player
// typed and nothing an AI wrote may be put in them: they are kept between
// sessions, and every villager reads them. In a line the player is always
// "the newcomer", as everywhere else.
//
// This file holds the rules. world-routes.js reads and writes the database.

import { validateId, isPlainObject, isInt, cleanText, noTags } from './lib.js';

// Only decides the picture in the game's history tab. The words do the rest.
export const NEWS_KINDS = [
  'god_seen', 'miracle', 'omen', 'death', 'killing', 'vampire_seen', 'uproar', 'battle',
  'conquest', 'ruler', 'arrival', 'feast', 'theft', 'fire', 'weather', 'story', 'other',
];

export const NEWS_LIMITS = {
  title: 60,          // the headline in the history tab
  text: 200,          // what the villagers have heard
  place: 60,
  knows: 300,         // what a story checkpoint changes for the villagers
  inAPrompt: 5,       // pieces of news a villager has in mind at once
  storyInAPrompt: 3,
  considered: 40,
  staleDays: 14,      // older than this, only the great things are still talked about
  great: 9,
  shaking: 8,         // news this heavy, today, and a villager may pray once more
  kept: 400,          // per world
  history: 100,       // what the tab gets at once
  perDay: 300,        // new pieces of news from one player in a day
};

const fail = (error) => ({ ok: false, error });

function ids(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  if (!validateId(body.sessionId)) return fail('bad sessionId');
  if (!validateId(body.playerId)) return fail('bad playerId');
  return null;
}

export function validateNewsRequest(body) {
  const bad = ids(body);
  if (bad) return bad;
  const { sessionId, playerId, kind, weight, gameDay, far } = body;
  if (!NEWS_KINDS.includes(kind)) return fail('bad kind');
  if (!isInt(weight, 1, 10)) return fail('bad weight');
  if (!isInt(gameDay, 0, 10_000_000)) return fail('bad gameDay');
  if (far !== undefined && typeof far !== 'boolean') return fail('bad far');
  const text = cleanText(body.text, NEWS_LIMITS.text);
  if (!text) return fail('bad text');
  const title = cleanText(body.title, NEWS_LIMITS.title);
  const place = cleanText(body.place, NEWS_LIMITS.place);
  return { ok: true, value: { sessionId, playerId, kind, weight, gameDay, far: far === true, text, title: title || text.slice(0, NEWS_LIMITS.title), place } };
}

export function validateStoryRequest(body) {
  const bad = ids(body);
  if (bad) return bad;
  const { sessionId, playerId, checkpoint, gameDay } = body;
  if (!validateId(checkpoint)) return fail('bad checkpoint');
  if (!isInt(gameDay, 0, 10_000_000)) return fail('bad gameDay');
  const title = cleanText(body.title, NEWS_LIMITS.title);
  if (!title) return fail('bad title');
  return { ok: true, value: { sessionId, playerId, checkpoint, gameDay, title, knows: cleanText(body.knows, NEWS_LIMITS.knows) } };
}

export function validateGoneRequest(body) {
  const bad = ids(body);
  if (bad) return bad;
  const { sessionId, playerId, npcId, gameDay } = body;
  if (!validateId(npcId)) return fail('bad npcId');
  if (!isInt(gameDay, 0, 10_000_000)) return fail('bad gameDay');
  return { ok: true, value: { sessionId, playerId, npcId, gameDay } };
}

export function validateHistoryRequest(body) {
  const bad = ids(body);
  if (bad) return bad;
  return { ok: true, value: { sessionId: body.sessionId, playerId: body.playerId } };
}

// Which pieces of news a villager has in mind: the heavy and the fresh. Small
// things are forgotten after two weeks; great ones never. Oldest first.
// rows: [{ id, text, place, weight, far, gameDay }]
export function pickNews(rows, today, limit = NEWS_LIMITS.inAPrompt) {
  const age = (r) => Math.max(0, today - r.gameDay);
  return rows
    .filter((r) => r.gameDay <= today && (age(r) <= NEWS_LIMITS.staleDays || r.weight >= NEWS_LIMITS.great))
    .sort((a, b) => (b.weight * 2 - Math.min(age(b), 20)) - (a.weight * 2 - Math.min(age(a), 20)) || b.id - a.id)
    .slice(0, limit)
    .sort((a, b) => a.gameDay - b.gameDay || a.id - b.id);
}

export function whenWord(gameDay, today) {
  const days = today - gameDay;
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

// Has something heavy happened today? Then a villager who has prayed may pray again.
export const shakenByNews = (rows, today) => rows.some((r) => r.gameDay === today && r.weight >= NEWS_LIMITS.shaking);

// Not everybody has small news on their mind. Heavy news is on every mind; of the
// rest, a share of the villagers by the weight: news of weight 5 is on the mind of
// every other one. Always the same ones for the same piece of news, so nobody
// forgets and remembers by turns.
export function onMind(npcId, n) {
  if (n.weight >= NEWS_LIMITS.shaking) return true;
  let h = 2166136261;
  for (const ch of `${npcId}:${n.id}`) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 10 < n.weight;
}

const newsLine = (n, today) => {
  const where = n.far ? ' (word from far away)' : (n.place ? ` (${noTags(n.place)})` : '');
  return `- ${whenWord(n.gameDay, today)}${where}: ${noTags(n.text)}`;
};

// The lines for a prompt. Empty when nothing has happened, so an old game that
// never sends news gets the very same prompt as before.
// story: [{ knows, gameDay }], oldest first.
// In a thought (talk false) a villager has in mind what is on their own mind. In
// a talk they know all of it, so that they can answer when asked, but only what
// is heavy and fresh is theirs to bring up: without that rule everybody tells
// every piece of news to everyone, every time.
export function worldLines({ news = [], story = [], today, npcId = '', talk = false }) {
  const lines = [];
  const stands = story.filter((s) => s.knows).slice(-NEWS_LIMITS.storyInAPrompt);
  if (stands.length) {
    lines.push('How things stand in the world now (you know this, as everybody does):', '<world_now>');
    for (const s of stands) lines.push(`- ${noTags(s.knows)}`);
    lines.push('</world_now>', '');
  }
  const picked = pickNews(talk ? news : news.filter((n) => onMind(npcId, n)), today);
  const loud = talk ? picked.filter((n) => n.weight >= NEWS_LIMITS.shaking && today - n.gameDay <= 1) : picked;
  const quiet = talk ? picked.filter((n) => !loud.includes(n)) : [];
  if (loud.length) {
    lines.push(
      talk
        ? 'News that is on everybody\'s lips right now:'
        : 'News you have heard, as the whole village has. It is on your mind as much as it would be on the mind of ' +
          'one like you; people speak of it, fear it or shrug at it, each in their own way. News is old by the second telling: ' +
          'once you have thought or spoken of a piece of it, you leave it be unless something new has happened in it. Most of your day is your own ' +
          'work, your own people and your own troubles:',
      '<news>', ...loud.map((n) => newsLine(n, today)), '</news>', '',
    );
  }
  if (quiet.length) {
    lines.push(
      'Other things everybody here has heard. You know them, but you do not bring them up yourself: you speak of ' +
      'them only if you are asked for news, or if the talk turns to them:',
      '<old_news>', ...quiet.map((n) => newsLine(n, today)), '</old_news>', '',
    );
  }
  return lines;
}

// Who lives here and what they do, and which places have a name. Without this a
// villager who is asked the way makes up a smith, a smithy and the road to it,
// and the next villager makes up another.
// people: [{ name, job, worksAt, gone, made }] (not the one who is asked). places: ids.
// How one who is dead stands in the list of people. died: { day, how } where the game has said how (deaths.js).
const DIED_OF = {
  age: 'old age', sickness: 'a sickness', killed: 'killed', god: 'struck down by a god', blood: 'found drained of blood', sun: 'burned by the sun',
  stake: 'a stake through the heart', hunter: 'killed by hunters', fire: 'fire', beast: 'a beast', cold: 'the cold', drowned: 'drowned',
  fell: 'a fall', storm: 'the storm', hunger: 'hunger', childbed: 'in childbed',
};
export function deadWords(died) {
  if (!died || !Number.isInteger(died.day)) return ' (dead and buried)';
  const of = Object.hasOwn(DIED_OF, died.how) ? `: ${DIED_OF[died.how]}` : '';
  return ` (dead since day ${died.day}${of})`;
}

export function villageLines({ people = [], places = [] }) {
  const lines = [];
  const known = people.filter((p) => p.name).slice(0, 80);
  if (known.length) {
    lines.push(
      'The people of this village. You know them all, and nobody else lives here. Some may have died or gone missing ' +
      'without it being marked here: trust what you remember and what you have heard about that.',
      '<people>',
    );
    for (const p of known) {
      const what = [noTags(p.job || ''), p.worksAt ? `at ${noTags(p.worksAt)}` : ''].filter(Boolean).join(', ');
      // One a god made: the whole village knows it, as it knows everything.
      const made = p.made ? ` (not born: ${p.made.by} made them full-grown${p.made.day === null ? '' : `, on day ${p.made.day}`})` : '';
      lines.push(`- ${noTags(p.name)}${what ? `: ${what}` : ''}${made}${p.gone ? deadWords(p.died) : ''}`);
    }
    lines.push('</people>');
  }
  const named = [...new Set(places.filter((id) => id !== 'home').map((id) => noTags(String(id)).replace(/^the_/, '').replace(/_/g, ' ')))].slice(0, 16);
  if (named.length) lines.push(`Places here that have a name: ${named.map((n) => `the ${n}`).join(', ')}, and each household's own home.`);
  if (lines.length) {
    lines.push(
      'When you speak of a person or show the way, use only these people and these places, or say where you last ' +
      'saw somebody, or that you do not know. Never make up a person, a name, a house, a workshop or a road.',
      'This is about those who live here. Whoever stands before you may be from outside, a god too: you are told who it is apart from this.',
      '',
    );
  }
  return lines;
}

export const PLACES_KEPT = 16;

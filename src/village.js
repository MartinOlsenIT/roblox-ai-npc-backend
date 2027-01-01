// The village builds and has children (the game's VillageWorks and VillageKin, 29 Dec 2026).
//
// The game itself decides everything that can be reckoned: where a work can stand, who is promised to whom, when a child
// is born and when it is grown. Three small things it asks a villager, because they are a matter of who that villager is:
//
//   /village/work    the builders agree on what to raise next: the first builder picks one of the game's own wishes,
//                    names it and says what is carved on it                                             (calls Claude)
//   /village/child   a child is born: the mother names it and says what it is like                      (calls Claude)
//   /village/grown   a child is grown: a parent says what work it takes up and who it has become        (calls Claude)
//   /village/state   no AI: what stands, who is paired and who is growing up, for the owner's page
//
// Nothing a player said is ever sent with these: the villager is asked with their own sheet (the game's fixed words) and the
// game's own count of the village. So what comes back holds no player's words, and the table "village" is kept when a world
// ends like the rest of the game's own count. A deleted save takes it along (saves.js).
//
// Every answer is checked here and again in the game, which has a plain answer of its own for each question: when the AI
// is away or the month's money is spent, the village still builds and children are still born.

import { validateId, isInt, cleanText, noTags } from './lib.js';
import { json, badRequest, logSecurity, loadNpc, takeAllowance, askCharacter, monthIsSpent } from './common.js';
import { cutAtWord } from './minds.js';

export const VILLAGE = {
  wishes: 5, builders: 6, taken: 80, trades: 30, tempers: 12, seen: 6, siblings: 8,
  name: 40, carved: 90, said: 140, childName: 14, nature: 140, saying: 80, sayings: 3, likes: 60, trade: 24, faith: 90, own: 220,
  room: 500,
  // (askings a day for one player: a game day is twenty minutes, and a village seldom has more than one of each in a game day)
  daily: { work: 12, child: 8, grown: 8 },
  // (what one part of the state may hold)
  works: 30, pairs: 20, young: 12, grown: 24,
};

const KINDS = { shrine: 'a shrine', temple: 'a temple', stave_temple: 'a stave temple', house: 'a new house', stalls: 'market stalls' };
const HOLY = new Set(['shrine', 'temple', 'stave_temple']);
const WISH_KEY = /^[A-Za-z0-9_:-]{1,64}$/;
const NAME = /^[\p{L}][\p{L}' -]{0,23}$/u;
const WORD = /^[\p{L}]{2,14}$/u;
const fail = (error) => ({ ok: false, error });
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => cutAtWord(noTags(cleanText(typeof v === 'string' ? v : '', max * 4)), max);
const list = (v, max) => Array.isArray(v) && v.length <= max;

function baseOf(body) {
  if (!isObject(body)) return fail('body must be an object');
  if (!validateId(body.sessionId)) return fail('bad sessionId');
  if (!validateId(body.playerId)) return fail('bad playerId');
  if (!isInt(body.gameDay, 0, 10000000)) return fail('bad gameDay');
  return { ok: true, value: { sessionId: body.sessionId, playerId: body.playerId, gameDay: body.gameDay } };
}

// One of the two who are asked about, as the game knows them.
function personOf(p) {
  if (!isObject(p) || !validateId(p.npcId) || typeof p.name !== 'string' || !NAME.test(p.name)) return null;
  return { npcId: p.npcId, name: p.name, job: text(p.job, 30), personality: text(p.personality, 40), faith: text(p.faith, 80) };
}

function tempersOf(v) {
  if (!list(v, VILLAGE.tempers) || v.length < 1) return null;
  const out = v.map((t) => (typeof t === 'string' ? cleanText(t, 40) : ''));
  return out.every((t) => t.length > 0 && t.length <= 40) ? out : null;
}

// ---------------------------------------------------------------------------
// What the game may send
// ---------------------------------------------------------------------------

export function validateWork(body) {
  const base = baseOf(body);
  if (!base.ok) return base;
  if (!list(body.wishes, VILLAGE.wishes) || body.wishes.length < 1) return fail('bad wishes');
  if (!list(body.builders, VILLAGE.builders) || !body.builders.every(validateId)) return fail('bad builders');
  const wishes = [];
  const seen = new Set();
  for (const w of body.wishes) {
    if (!isObject(w) || typeof w.key !== 'string' || !WISH_KEY.test(w.key) || seen.has(w.key)) return fail('bad wish key');
    if (!Object.hasOwn(KINDS, w.kind)) return fail('bad wish kind');
    if (typeof w.where !== 'string' || w.where.length > 80) return fail('bad wish where');
    if (w.god !== undefined && w.god !== null && !validateId(w.god)) return fail('bad wish god');
    if (w.why !== undefined && w.why !== null && !validateId(w.why)) return fail('bad wish why');
    if (w.from !== undefined && w.from !== null && !Object.hasOwn(KINDS, w.from)) return fail('bad wish from');
    if (w.deed !== undefined && w.deed !== null && (typeof w.deed !== 'string' || w.deed.length > 160)) return fail('bad wish deed');
    if (w.who !== undefined && w.who !== null && (!list(w.who, 4) || !w.who.every((n) => typeof n === 'string' && NAME.test(n)))) return fail('bad wish who');
    seen.add(w.key);
    wishes.push({ key: w.key, kind: w.kind, where: text(w.where, 80), god: w.god || null, why: w.why || null, from: w.from || null, deed: text(w.deed, 160), who: w.who || [] });
  }
  return { ok: true, value: { ...base.value, wishes, builders: body.builders } };
}

export function validateChild(body) {
  const base = baseOf(body);
  if (!base.ok) return base;
  const mother = personOf(body.mother);
  const father = personOf(body.father);
  if (!mother || !father) return fail('bad parent');
  if (body.sex !== 'girl' && body.sex !== 'boy') return fail('bad sex');
  if (!list(body.taken, VILLAGE.taken) || !body.taken.every((n) => typeof n === 'string' && n.length <= 24)) return fail('bad taken');
  const siblings = body.siblings === undefined ? [] : body.siblings;
  if (!list(siblings, VILLAGE.siblings) || !siblings.every((n) => typeof n === 'string' && NAME.test(n))) return fail('bad siblings');
  const tempers = tempersOf(body.tempers);
  if (!tempers) return fail('bad tempers');
  return { ok: true, value: { ...base.value, mother, father, sex: body.sex, taken: body.taken.map((n) => cleanText(n, 24)), siblings, tempers } };
}

export function validateGrown(body) {
  const base = baseOf(body);
  if (!base.ok) return base;
  if (!validateId(body.npcId)) return fail('bad npcId');
  const c = body.child;
  if (!isObject(c) || typeof c.name !== 'string' || !NAME.test(c.name) || (c.sex !== 'girl' && c.sex !== 'boy')) return fail('bad child');
  const mother = personOf(body.mother);
  const father = personOf(body.father);
  if (!mother || !father) return fail('bad parent');
  if (!list(body.trades, VILLAGE.trades) || body.trades.length < 1 || !body.trades.every(validateId)) return fail('bad trades');
  const tempers = tempersOf(body.tempers);
  if (!tempers) return fail('bad tempers');
  const seen = c.seen === undefined ? [] : c.seen;
  if (!list(seen, VILLAGE.seen) || !seen.every((s) => typeof s === 'string' && s.length <= 80)) return fail('bad seen');
  return {
    ok: true,
    value: {
      ...base.value, npcId: body.npcId, mother, father, trades: body.trades, tempers,
      child: {
        name: c.name, sex: c.sex, temper: text(c.temper, 40), nature: text(c.nature, VILLAGE.nature), likes: text(c.likes, VILLAGE.likes),
        fears: text(c.fears, VILLAGE.likes), seen: seen.map((s) => text(s, 80)).filter(Boolean), orphan: c.orphan === true,
      },
    },
  };
}

// The game's own count of the village, one part at a time (so that no part outgrows what one request may hold).
const PARTS = {
  works: { works: VILLAGE.works },
  kin: { pairs: VILLAGE.pairs, young: VILLAGE.young },
  grown: { grown: VILLAGE.grown },
};
const day = (v) => (isInt(v, 0, 10000000) ? v : null);
const SHAPES = {
  works: (w) => (Object.hasOwn(KINDS, w.kind) ? {
    kind: w.kind, god: validateId(w.god) ? w.god : null, name: text(w.name, 60), carved: text(w.carved, VILLAGE.carved), where: text(w.where, 80),
    begun: day(w.begun), done: day(w.done), part: isInt(w.part, 0, 100) ? w.part : 0,
    making: text(w.making, 40), need: validateId(w.need) ? w.need : null, have: isInt(w.have, 0, 99) ? w.have : 0, of: isInt(w.of, 0, 99) ? w.of : 0,
  } : null),
  pairs: (p) => (typeof p.woman === 'string' && NAME.test(p.woman) && typeof p.man === 'string' && NAME.test(p.man) && validateId(p.state) ? {
    woman: p.woman, man: p.man, state: p.state, since: day(p.since), due: day(p.due), canon: p.canon === true,
  } : null),
  young: (c) => (typeof c.name === 'string' && NAME.test(c.name) ? {
    name: c.name, sex: c.sex === 'f' ? 'f' : 'm', mother: text(c.mother, 24), father: text(c.father, 24), born: day(c.born), stage: validateId(c.stage) ? c.stage : '',
    temper: text(c.temper, 40), nature: text(c.nature, VILLAGE.nature), ai: c.ai === true,
    sayings: (Array.isArray(c.sayings) ? c.sayings : []).slice(0, 4).map((s) => text(s, VILLAGE.saying)).filter(Boolean),
  } : null),
  grown: (g) => (typeof g.name === 'string' && NAME.test(g.name) ? {
    name: g.name, sex: g.sex === 'f' ? 'f' : 'm', mother: text(g.mother, 24), father: text(g.father, 24), born: day(g.born), grown: day(g.grown), dead: g.dead === true,
    trade: text(g.trade, VILLAGE.trade), temper: text(g.temper, 40), about: text(g.about, VILLAGE.own), npcId: validateId(g.npcId) ? g.npcId : null,
  } : null),
};

export function validateState(body) {
  const base = baseOf(body);
  if (!base.ok) return base;
  if (!Object.hasOwn(PARTS, body.part)) return fail('bad part');
  if (!isInt(body.day, 0, 10000000)) return fail('bad day');
  const state = { day: body.day };
  for (const [key, most] of Object.entries(PARTS[body.part])) {
    if (!list(body[key], most)) return fail(`bad ${key}`);
    const rows = [];
    for (const raw of body[key]) {
      const row = isObject(raw) ? SHAPES[key](raw) : null;
      if (!row) return fail(`bad ${key} entry`);
      rows.push(row);
    }
    state[key] = rows;
  }
  return { ok: true, value: { ...base.value, part: body.part, state } };
}

// ---------------------------------------------------------------------------
// The forms the AI fills in, and what it is told
// ---------------------------------------------------------------------------

const str = (description) => ({ type: 'string', description });
const form = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

export function workTool(keys) {
  return {
    name: 'village_work',
    description: 'Say which one thing the builders raise next, what it is called and what is carved on it.',
    strict: true,
    input_schema: form({
      key: { type: 'string', enum: keys, description: 'The key of the one you choose, from the list.' },
      name: str(`A holy place only: what people will call it, two to four words, such as "Thor's Stone" or "The High Hall", under ${VILLAGE.name} characters. A house or the stalls: "".`),
      carved: str(`A holy place only: the one short line cut in runes on its post, in plain words, under ${VILLAGE.carved} characters. A house or the stalls: "".`),
      said: str(`What you say aloud to the other builders as you begin, one short sentence under ${VILLAGE.said} characters.`),
    }),
  };
}

const GODS = { odin: 'Odin', thor: 'Thor', freyja: 'Freyja', loki: 'Loki', heimdall: 'Heimdall', hel: 'Hel' };
const WHY = {
  marked_ground: 'the god has marked that ground, and people have seen it',
  newly_wed: 'they are newly wed and have no house of their own',
  to_be_wed: 'they are promised to each other and have no house to move into',
  a_home: 'more people live here than there are hearths for',
  trade: 'traders have nowhere to lay out their wares',
};
const godOf = (id) => GODS[id] || 'the gods';

export function wishLine(w) {
  const where = w.where ? `, ${w.where}` : '';
  if (HOLY.has(w.kind)) {
    const over = w.from ? ` where ${KINDS[w.from].replace(/^a /, 'the ')} to ${godOf(w.god)} already stands (its stones go into the new one)` : ' on the ground the god marked';
    return `- [${w.key}] ${KINDS[w.kind]} to ${godOf(w.god)}${over}${where}.${w.deed ? ` What was seen there: "${w.deed.replace(/"/g, "'")}"` : ''}`;
  }
  if (w.kind === 'house') {
    const who = w.who.length ? ` for ${w.who.join(' and ')}` : '';
    return `- [${w.key}] a new house${who}${where}: ${WHY[w.why] || WHY.a_home}.`;
  }
  return `- [${w.key}] market stalls${where}: ${WHY[w.why] || WHY.trade}.`;
}

export function workContent({ wishes, gameDay }) {
  return [
    `It is first light on day ${gameDay}. You are one of the village's builders, and today the builders agree on what to raise next.`,
    'Only one thing is built at a time, with your own hands: field stones are gathered, timber is felled and carried in, and it rises part by part over some days.',
    '',
    'What could be begun now:',
    ...wishes.map(wishLine),
    '',
    'Choose the one the village needs most, as YOU see it, being who you are and holding to the gods you hold to.',
    'Answer with village_work.',
  ].join('\n');
}

export function sanitizeWork(input, wishes) {
  if (!isObject(input)) return null;
  const wish = wishes.find((w) => w.key === input.key);
  if (!wish) return null;
  const holy = HOLY.has(wish.kind);
  const name = holy ? text(input.name, VILLAGE.name).replace(/[^\p{L}' -]/gu, '').trim() : '';
  return {
    key: wish.key,
    name: name.length >= 3 ? name : '',
    carved: holy ? text(input.carved, VILLAGE.carved).replace(/"/g, "'") : '',
    said: text(input.said, VILLAGE.said).replace(/"/g, "'"),
  };
}

export function childTool(tempers) {
  return {
    name: 'village_child',
    description: 'Name your newborn child and say what it will be like.',
    strict: true,
    input_schema: form({
      name: str(`The child's name: one Norse name of your own time and place, one word, under ${VILLAGE.childName} letters, not one of the names that are taken.`),
      temper: { type: 'string', enum: tempers, description: 'The temper the child grows into, from the list.' },
      nature: str(`One sentence about what the child is like, as "She ..." or "He ...", under ${VILLAGE.nature} characters. Something of each parent may show in it.`),
      sayings: {
        type: 'array',
        description: `Exactly ${VILLAGE.sayings} things the child says when it is old enough to run about the village: a small child's own words about its own small world, each under ${VILLAGE.saying} characters. Nothing of blood, killing or the gods' secrets.`,
        items: { type: 'string' },
      },
      likes: str(`What the child likes best, a few words, under ${VILLAGE.likes} characters.`),
      fears: str(`What the child is afraid of, a few words, under ${VILLAGE.likes} characters.`),
    }),
  };
}

export function childContent({ mother, father, sex, taken, siblings, tempers, gameDay, asMother }) {
  const other = asMother ? father : mother;
  const she = sex === 'girl' ? 'she' : 'he';
  return [
    `Day ${gameDay}. Your child is born today: a ${sex}. ${asMother ? 'You bore it' : `${mother.name} bore it`}, and it is well.`,
    `The ${asMother ? 'father' : 'mother'} is ${other.name}${other.job ? `, ${other.job}` : ''}${other.personality ? ` (${other.personality})` : ''}.`,
    siblings.length ? `The child's brothers and sisters: ${siblings.join(', ')}.` : 'It is your first child together.',
    '',
    `Name the child as the two of you would. These names are taken by somebody living or remembered here, so choose another: ${taken.join(', ')}.`,
    `Then say what ${she} will be like as ${she} grows, as a parent sees it in the first days. The tempers people here have: ${tempers.join('; ')}.`,
    'Answer with village_child.',
  ].join('\n');
}

const sameName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }) === 0;

export function sanitizeChild(input, { taken, tempers }) {
  if (!isObject(input)) return null;
  let name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!WORD.test(name) || taken.some((t) => sameName(t, name))) name = '';
  else name = name[0].toUpperCase() + name.slice(1).toLowerCase();
  const sayings = (Array.isArray(input.sayings) ? input.sayings : []).map((s) => text(s, VILLAGE.saying).replace(/"/g, "'")).filter(Boolean).slice(0, VILLAGE.sayings);
  return {
    name,
    temper: tempers.includes(input.temper) ? input.temper : '',
    nature: text(input.nature, VILLAGE.nature),
    sayings,
    likes: text(input.likes, VILLAGE.likes),
    fears: text(input.fears, VILLAGE.likes),
  };
}

export function grownTool(trades, tempers) {
  return {
    name: 'village_grown',
    description: 'Say what work your grown child takes up and who they have become.',
    strict: true,
    input_schema: form({
      role: { type: 'string', enum: trades, description: 'The kind of work, from the list.' },
      trade: str(`The word people here use for that work, one to three words, letters only, such as "net maker" or "shepherd", under ${VILLAGE.trade} characters.`),
      temper: { type: 'string', enum: tempers, description: 'The temper they have as a grown one: often the one they had as a child, sometimes changed by what they saw.' },
      faith: str(`Which gods they hold to and how, one short line under ${VILLAGE.faith} characters.`),
      own: str(`Two short sentences about who they are now, as "She ..." or "He ...", under ${VILLAGE.own} characters in all: it is what they will know of themselves. Only what follows from their childhood here.`),
    }),
  };
}

export function grownContent({ child, mother, father, trades, tempers, gameDay, asMother }) {
  const other = asMother ? father : mother;
  const [she, her] = child.sex === 'girl' ? ['she', 'her'] : ['he', 'his'];
  return [
    `Day ${gameDay}. ${child.name}, your ${child.sex === 'girl' ? 'daughter' : 'son'} with ${other.name}, is grown today: no child any more, but one of the village's own, with work of ${her} own.`,
    `${other.name} is ${other.job || 'of this village'}${other.personality ? ` (${other.personality})` : ''}.`,
    `As a child ${she} was: ${[child.temper, child.nature].filter(Boolean).join('. ') || 'like any child here'}`,
    child.likes ? `What ${she} liked best: ${child.likes}.` : '',
    child.fears ? `What ${she} feared: ${child.fears}.` : '',
    child.seen.length ? `What happened in the village while ${she} grew up: ${child.seen.join('; ')}.` : '',
    '',
    `Say what ${she} takes up and who ${she} has become. The kinds of work there are: ${trades.join(', ')}. The tempers people here have: ${tempers.join('; ')}.`,
    'Answer with village_grown.',
  ].filter((line) => line !== '').join('\n');
}

export function sanitizeGrown(input, { trades, tempers }) {
  if (!isObject(input)) return null;
  const trade = text(input.trade, VILLAGE.trade).toLowerCase();
  return {
    role: trades.includes(input.role) ? input.role : '',
    trade: /^[\p{L}][\p{L}' -]*$/u.test(trade) ? trade : '',
    temper: tempers.includes(input.temper) ? input.temper : '',
    faith: text(input.faith, VILLAGE.faith),
    own: text(input.own, VILLAGE.own),
  };
}

// ---------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------

// The first of these villagers that this world knows, checked against the player. A Response when nobody can be asked.
async function whoAnswers(env, { sessionId, playerId }, ids, path, kind) {
  let npc = null;
  let by = '';
  for (const id of ids.slice(0, 2)) {
    npc = await loadNpc(env, sessionId, id);
    if (npc) { by = id; break; }
  }
  if (!npc) return { refused: json({ error: 'npc_not_found' }, 404) };
  if (npc.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', path, sessionId, playerId);
    return { refused: json({ error: 'forbidden' }, 403) };
  }
  if (npc.ended_at !== null) return { refused: json({ error: 'session_over' }, 409) };
  if (await monthIsSpent(env)) return { refused: json({ error: 'budget_spent' }, 503) };
  if (!(await takeAllowance(env, `v${kind[0]}:${playerId}`, { daily: VILLAGE.daily[kind] }))) return { refused: json({ error: 'rate_limited' }, 429) };
  return { npc, by };
}

const ask = (env, world, npc, content, tool) => askCharacter(env, {
  npc, world, messages: [{ role: 'user', content }], tool: tool.name, only: tool, purpose: 'village', room: VILLAGE.room,
});

export async function handleVillageWork(env, body, path) {
  const checked = validateWork(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const v = checked.value;
  if (v.builders.length === 0) return json({ error: 'npc_not_found' }, 404);
  const { npc, by, refused } = await whoAnswers(env, v, v.builders, path, 'work');
  if (refused) return refused;
  const input = await ask(env, v.sessionId, npc, workContent(v), workTool(v.wishes.map((w) => w.key)));
  const made = input ? sanitizeWork(input, v.wishes) : null;
  if (!made) return json({ error: 'ai_unavailable' }, 502);
  return json({ ...made, by });
}

export async function handleVillageChild(env, body, path) {
  const checked = validateChild(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const v = checked.value;
  const { npc, by, refused } = await whoAnswers(env, v, [v.mother.npcId, v.father.npcId], path, 'child');
  if (refused) return refused;
  const input = await ask(env, v.sessionId, npc, childContent({ ...v, asMother: by === v.mother.npcId }), childTool(v.tempers));
  const made = input ? sanitizeChild(input, v) : null;
  if (!made) return json({ error: 'ai_unavailable' }, 502);
  return json({ ...made, by });
}

export async function handleVillageGrown(env, body, path) {
  const checked = validateGrown(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const v = checked.value;
  const { npc, by, refused } = await whoAnswers(env, v, [v.mother.npcId, v.father.npcId], path, 'grown');
  if (refused) return refused;
  const input = await ask(env, v.sessionId, npc, grownContent({ ...v, asMother: by === v.mother.npcId }), grownTool(v.trades, v.tempers));
  const made = input ? sanitizeGrown(input, v) : null;
  if (!made) return json({ error: 'ai_unavailable' }, 502);
  return json({ ...made, by });
}

export async function handleVillageState(env, body, path) {
  const checked = validateState(body);
  if (!checked.ok) return badRequest(env, path, checked.error, body);
  const { sessionId, playerId, gameDay, part, state } = checked.value;
  const session = await env.DB.prepare('SELECT player_id, ended_at FROM sessions WHERE id = ?').bind(sessionId).first();
  if (!session) return json({ error: 'session_not_found' }, 404);
  if (session.player_id !== playerId) {
    await logSecurity(env, 'wrong_session', path, sessionId, playerId);
    return json({ error: 'forbidden' }, 403);
  }
  if (session.ended_at !== null) return json({ error: 'session_over' }, 409);
  await env.DB.prepare(
    `INSERT INTO village (session_id, part, game_day, state, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(session_id, part) DO UPDATE SET game_day = excluded.game_day, state = excluded.state, updated_at = excluded.updated_at`,
  ).bind(sessionId, part, gameDay, JSON.stringify(state), Date.now()).run();
  return json({ ok: true });
}

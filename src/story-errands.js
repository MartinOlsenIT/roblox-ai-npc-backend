// Errands a villager makes up for the story screen: a small story of one to three steps, written by the AI in a fixed form
// that the game can run and judge by itself. "The AI makes it up, the game decides": the game sends the menu of what an
// errand may use (people who live, places that are there, deeds, standings, news keys), and nothing comes back that is not
// on that menu. The game checks it once more on its side and may still turn it down.
//
// Pure functions only (the request, the tool, the words for the AI, the sanitizer). The route is in story-routes.js.

import { validateId, isInt, isPlainObject, cleanText, noTags } from './lib.js';

// The sizes are the game's own (StoryWeave.LIMITS). The game cuts again, so these only keep a cut from landing mid-word there.
export const ERRAND_FORM = {
  title: 60, blurb: 260, told: 200, goal: 80, hint: 200, press: 30, prompt: 140, option: 90, line: 220,
  steps: 3, lines: 3, options: 3, count: 3, adds: 2,
};
// room: tokens for one errand. tries: asked-for errands per player in a real day (the game asks for one a game day, and
// again only when one was turned down).
export const ERRAND = { room: 2500, tries: 24, people: 12, places: 60, standings: 20, keys: 10, behind: 8, before: 8, memories: 8, kin: 140 };

export const ERRAND_KINDS = ['go', 'talk', 'watch', 'look', 'deed', 'choice'];
const MOVES = [-2, -1, 1];

// What the village hears, by the game's key: told to the AI so that it can pick one. The sentence itself is the game's.
const NEWS_WORDS = {
  good_turn: 'the village hears that the newcomer did you a good turn',
  fell_out: 'the village hears that you and the newcomer have fallen out',
  after_dark: 'the village hears that the newcomer was out after dark on an errand for you, and came back alive',
  found: 'the village hears that the newcomer found what you had been looking for',
};
const DEED_WORDS = { fed: 'the newcomer drinks blood from a living person (only one of the blood can; ask it only if you know what they are)' };

const fail = (error) => ({ ok: false, error });
const KEY = /^[A-Za-z0-9_:]{1,48}$/;
const NAME = /^[\p{L}][\p{L} '-]{0,39}$/u;
const list = (v, most) => (Array.isArray(v) ? v.slice(0, most) : null);

// POST /story/errand { sessionId, playerId, npcId, gameDay, menu }
export function validateErrandAsk(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const { sessionId, playerId, npcId, gameDay, menu } = body;
  if (!validateId(sessionId)) return fail('bad sessionId');
  if (!validateId(playerId)) return fail('bad playerId');
  if (!validateId(npcId)) return fail('bad npcId');
  if (!isInt(gameDay, 0, 10_000_000)) return fail('bad gameDay');
  if (!isPlainObject(menu) || !isPlainObject(menu.from)) return fail('bad menu');
  if (typeof menu.from.name !== 'string' || !NAME.test(menu.from.name)) return fail('bad asker');

  const people = [];
  for (const p of list(menu.people, ERRAND.people) || []) {
    if (!isPlainObject(p) || typeof p.name !== 'string' || !NAME.test(p.name)) return fail('bad person');
    people.push({ name: p.name, trade: cleanText(p.trade, 40) });
  }
  const places = [];
  for (const p of list(menu.places, ERRAND.places) || []) {
    if (!isPlainObject(p) || typeof p.id !== 'string' || !KEY.test(p.id)) return fail('bad place');
    places.push({ id: p.id, what: cleanText(p.what, 80) });
  }
  if (places.length === 0) return fail('no places');
  const standings = [];
  for (const s of list(menu.standings, ERRAND.standings) || []) {
    if (!isPlainObject(s) || typeof s.id !== 'string' || !KEY.test(s.id)) return fail('bad standing');
    standings.push({ id: s.id, name: cleanText(s.name, 40), text: cleanText(s.text, 120) });
  }
  const keys = (v) => (list(v, ERRAND.keys) || []).filter((k) => typeof k === 'string' && KEY.test(k));
  const sentences = (v, most, max) => (list(v, most) || []).map((s) => cleanText(s, max)).filter(Boolean);
  const from = menu.from;
  const player = isPlainObject(menu.player) ? menu.player : {};

  return {
    ok: true,
    value: {
      sessionId, playerId, npcId, gameDay,
      menu: {
        from: { name: from.name, trade: cleanText(from.trade, 40), role: cleanText(from.role, 60), temper: cleanText(from.temper, 60), faith: cleanText(from.faith, 60) },
        mortal: player.mortal !== false,
        night: player.time === 'night',
        people, places, standings,
        deeds: keys(menu.deeds), news: keys(menu.news),
        // (the game's own sentences of the hand-written chapters; and titles the AI itself wrote earlier, which are names and no more)
        behind: sentences(menu.behind, ERRAND.behind, 200),
        before: sentences(menu.before, ERRAND.before, ERRAND_FORM.title),
      },
    },
  };
}

// POST /story/errand/judged { sessionId, playerId, errandId, taken, why }
export function validateErrandJudged(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const { sessionId, playerId, errandId, taken } = body;
  if (!validateId(sessionId)) return fail('bad sessionId');
  if (!validateId(playerId)) return fail('bad playerId');
  if (!isInt(errandId, 1, Number.MAX_SAFE_INTEGER)) return fail('bad errandId');
  if (typeof taken !== 'boolean') return fail('bad taken');
  return { ok: true, value: { sessionId, playerId, errandId, taken, why: taken ? '' : cleanText(body.why, 160) } };
}

// POST /story/errand/ended {sessionId, playerId, errandId, option?, gameDay?}: the game says that an errand it took has been
// done to its end. option is the place of the chosen option, counted from 1 as the options were sent, or absent with no choice.
export function validateErrandEnded(body) {
  if (!isPlainObject(body)) return fail('body must be an object');
  const { sessionId, playerId, errandId, option, gameDay } = body;
  if (!validateId(sessionId)) return fail('bad sessionId');
  if (!validateId(playerId)) return fail('bad playerId');
  if (!isInt(errandId, 1, Number.MAX_SAFE_INTEGER)) return fail('bad errandId');
  if (option !== undefined && option !== null && !isInt(option, 1, ERRAND_FORM.options)) return fail('bad option');
  if (gameDay !== undefined && gameDay !== null && !isInt(gameDay, 0, 10000000)) return fail('bad gameDay');
  return { ok: true, value: { sessionId, playerId, errandId, option: option ?? null, gameDay: gameDay ?? null } };
}

// Who has a part in an errand, kept beside it until the game says how it ended: the options' words, and the first thing each
// villager says in the steps (at 0) and in each option (at 1, 2, 3). ids: name -> npc id of those the backend knows.
export function errandCast(errand, ids) {
  const parts = [];
  const add = (say, at) => {
    const seen = new Set();
    for (const l of say || []) {
      if (!l.who || !ids[l.who] || seen.has(l.who)) continue;
      seen.add(l.who);
      if (at === 0 && parts.some((p) => p.at === 0 && p.npcId === ids[l.who])) continue;
      parts.push({ npcId: ids[l.who], at, line: l.text });
    }
  };
  let options = [];
  for (const s of errand.steps) {
    add(s.say, 0);
    if (s.kind === 'choice') {
      options = s.options.map((o) => o.text);
      s.options.forEach((o, i) => add(o.say, i + 1));
    }
  }
  return { options, parts };
}

// What each of them remembers when it is over: [{ npcId, type, importance, note }]. The one who asked remembers that it was
// done and what was chosen; the others, that the newcomer came to them about it, and what they answered.
export function errandEndMemories({ cast, option, askerId, askerName, title }) {
  const chosen = option !== null && cast.options[option - 1] ? option : null;
  const quote = (s) => `"${String(s).replace(/"/g, "'")}"`;
  const mine = (npcId) => cast.parts.find((p) => p.npcId === npcId && p.at === chosen && chosen !== null)
    || cast.parts.find((p) => p.npcId === npcId && p.at === 0);
  const out = [];
  const asker = chosen !== null ? cast.parts.find((p) => p.npcId === askerId && p.at === chosen) : null;
  out.push({
    npcId: askerId, type: 'errand_done', importance: 7,
    note: `The newcomer did what I asked of them (${quote(title)}).${chosen !== null ? ` At the end they chose: ${quote(String(cast.options[chosen - 1]).replace(/[.!?]+$/, ''))}.` : ''}${asker ? ` I said: ${quote(asker.line)}` : ''}`,
  });
  for (const npcId of new Set(cast.parts.map((p) => p.npcId))) {
    if (npcId === askerId) continue;
    const part = mine(npcId);
    if (!part) continue; // (they speak only in an option that was not chosen: for them nothing happened)
    out.push({ npcId, type: 'errand_part', importance: 5, note: `The newcomer came to me on an errand for ${askerName} (${quote(title)}). I told them: ${quote(part.line)}` });
  }
  return out;
}

export function storyErrandTool() {
  const F = ERRAND_FORM;
  const text = (description) => ({ type: 'string', description });
  const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  const say = {
    type: 'array',
    description: `What is shown AFTER this is done: one to ${F.lines} lines (a choice step itself has none, its options have them). They carry the story: what was found, seen or answered. After a talk, at least one line with who = the one they talked with. Never the asking.`,
    items: object({
      who: text('Who speaks: a name from the list of people, your own name only where the newcomer stands before you again, or "" for the telling voice, which says what happened as a saga would.'),
      text: text(`The line, under ${F.line} characters. Plain words, no stage directions.`),
    }),
  };
  const ends = object({
    adds: {
      type: 'array',
      description: `How the newcomer stands afterwards: no entries, or at most ${F.adds}.`,
      items: object({
        standing: text('An id from the list of standings.'),
        by: { type: 'integer', enum: MOVES, description: '1: a step better. -1: a step worse. -2: much worse.' },
      }),
    },
    news: text('What the village hears of it: a key from the list of news, or "none".'),
  });
  return {
    name: 'story_errand',
    description: 'Write the one errand you ask of the newcomer, in the form the game can run.',
    strict: true,
    input_schema: object({
      title: text(`The name of the errand, under ${F.title} characters.`),
      blurb: text(`What is asked and why, told by the telling voice, in two or three short sentences, under ${F.blurb - 60} characters in all: you by your name, the newcomer as "you". Never "I" or "my".`),
      told: text(`One sentence for the saga when it is done, beginning "You ", under ${F.told} characters. True whichever way it ended: what they did for you, not how it came out. You by your name, never "I" or "my".`),
      steps: {
        type: 'array',
        description: `One to ${F.steps} steps, in the order they are done.`,
        items: object({
          kind: { type: 'string', enum: ERRAND_KINDS, description: 'What the newcomer must do. choice only as the last step.' },
          goal: text(`What the list of errands shows for this step: a short order, under ${F.goal} characters.`),
          hint: text(`How to do it, or why, under ${F.hint} characters. Or "".`),
          say,
          place: text('For go, watch and look, and for a choice made at a place: an id from the list of places. Otherwise "".'),
          when: { type: 'string', enum: ['any', 'day', 'night'], description: 'For go: the hour it must be done in. Otherwise any.' },
          who: text('For talk: a name from the list of people, or your own name when they are to come back to you. Otherwise "".'),
          until: { type: 'string', enum: ['none', 'day', 'night'], description: 'For watch: day = they keep watch through the night until morning. night = through the day until dusk. Otherwise none.' },
          press: text(`For look: the words on the key that does it, under ${F.press} characters ("Search the cart"). For watch: the words on the key that lets the hours pass, or "". Otherwise "".`),
          deed: text('For deed: a key from the list of deeds. Otherwise "".'),
          count: { type: 'integer', enum: [1, 2, 3], description: 'For deed: how many times. Otherwise 1.' },
          prompt: text(`For choice: the question, as the telling voice puts it, under ${F.prompt} characters. Otherwise "".`),
          options: {
            type: 'array',
            description: `For choice: two or ${F.options} things the newcomer can do. Otherwise no entries.`,
            items: object({
              text: text(`What the newcomer does, under ${F.option} characters. Their own doing, possible whatever others did.`),
              say,
              ends,
            }),
          },
        }),
      },
      ends: { ...ends, description: 'What comes of the errand when its last step is no choice. With a choice last: no adds and news "none", since each option has its own.' },
    }),
  };
}

// The words for the AI. lines: what this villager remembers and feels, already worded by the caller.
// Said to the AI at the second asking, for the faults a word can mend.
const AGAIN = {
  talk_unanswered: 'a talk step had lines, but none whose who is the very name of the one they talk with (who: "Frode", not "" and not "Frode the farmer").',
  talk_no_lines: 'a talk step had no lines at all in say. The one they talk with must answer there, in a line with who = that name.',
  step_shows_nothing: 'a go, look or watch step had no line of what was seen or found.',
  bad_person: 'somebody in it is not on the list of people.',
  bad_place: 'a place in it is not on the list of places.',
  choice_not_last: 'the choice was not the last step.',
  too_few_options: 'the choice had fewer than two usable options.',
  blurb_long: `the blurb was too long and had to be cut: two or three short sentences, under ${ERRAND_FORM.blurb - 60} characters in all, the asking among them.`,
  line_long: `a line was longer than ${ERRAND_FORM.line} characters and had to be cut: one or two short sentences a line.`,
  seasons: 'it spoke of a season or a feast of the year (summer, winter, snow, Yule), and the game has none.',
};

// again: why the answer before this one could not be used (a fixed key), when this is the second asking.
export function buildErrandContent({ menu, gameDay, name, lines = [], kin = {}, again = '' }) {
  const F = ERRAND_FORM;
  const q = (s) => noTags(s);
  const out = [
    "The game's own lines, spoken by nobody:",
    `You, ${q(name)}, have something you want done, and the newcomer is the one you will ask. Think of ONE errand you would truly ask of them now:`,
    'out of your trade, your worries, your temper, your faith, what you remember of them and what goes on in the village.',
    'It is a small story of its own with a beginning and an end, and something should be at stake in it for you. Not a list of chores.',
    'Begin from something of your own: a grudge, a worry, a prayer, one of your kin, something you saw or remember. Lost goods and unpaid debts are the',
    'commonest errands there are: choose one only when your own memories point there.',
    'The valley is green and the game has no seasons and no feasts of the year: no snow, frost, autumn, winter, midwinter or Yule.',
    '',
    `It is day ${gameDay}, and it is ${menu.night ? 'night' : 'day'} now. ${menu.mortal ? 'The newcomer is a mortal, as far as anyone knows.' : 'The newcomer is of the blood, a vampire, though you know that only if your memories say so.'}`,
  ];
  const sheet = [['trade', menu.from.trade], ['place among people', menu.from.role], ['temper', menu.from.temper], ['faith', menu.from.faith]].filter(([, v]) => v);
  if (sheet.length) out.push(`The game says of you: ${sheet.map(([k, v]) => `${k}: ${q(v)}`).join('; ')}.`);
  if (lines.length) out.push('', ...lines);

  out.push(
    '',
    'WHAT THE GAME CAN DO. It can only know that the newcomer is at a place, at an hour, has talked with a person, has pressed a key at a place, or has chosen.',
    'It cannot know that a thing is carried, that a fight is won or that certain words were said. So build the errand from the steps below,',
    'and let the lines shown after a step tell what was found, seen or said there. A thing that is found or carried lives in those lines only.',
    '- go: they go to a place, by day, by night or at any hour.',
    '- talk: they talk with one person. The lines after the step are what came of that talk.',
    '- watch: they go to a place and stay there until the hour turns (through the night until morning, or through the day until dusk).',
    '- look: they search or look at something at a place, with a key.',
    '- deed: they do one of the deeds on the list. Most errands need none.',
    '- choice: only as the last step. The newcomer must choose between two or three things, and each has its own end. A good errand often ends in one.',
    '',
    'HOW IT IS TOLD. The newcomer first reads the title and the blurb: the telling voice says what you ask and why, with you by your name and the newcomer as "you"',
    `("${q(name)} has ... and asks you to ..."). What you ask belongs there. The lines of a step are shown only AFTER that step is done, so they are what came of it:`,
    'after a talk, what the one they talked with answered, in that one\'s own manner; after a search, what was found; never you sending them off.',
    'Your own voice comes back only in a last step or an option where the newcomer stands before you again. Every option has at least one line, and its own end.',
    'EVERY step but the choice has at least one line. A talk step has at least one line whose who is the very one they talk with: that is their answer,',
    'and without it nothing was said. A go, a look and a watch each have a line of what was seen or found there. A later step may only build on what a line showed.',
    'A talk step, as an example of the shape: kind "talk", who "Aud", say [{ who "Aud", text "I saw him by the well before light." }]. The name alone, as the list has it.',
    'Do not open with a talk with yourself: they have just spoken with you. Nothing may be known in an option that no step showed (if they are to name a thief, a step must have shown who it was).',
    'A choice has a place only when the choosing truly happens there; home_door is the newcomer\'s own door, not yours.',
    'The question of a choice (prompt) asks what the newcomer does now, and every option is an answer to that very question.',
    'A hint says only what the newcomer already knows by then; do not guess where somebody stands or sits.',
    'People are bound to each other as the list of people says (mates, kin). Make up no other bonds between them, and treat no two of them as strangers.',
    'The options are things the newcomer does. The sentence for the saga (told) must be true whichever option is chosen, so it tells what they did for you and not how it ended.',
    'Keep every name, thing and number the same from the blurb to the last line: whose it is, where it was, who was seen, how many there were.',
    '',
    `One to ${F.steps} steps. Use only ids and names from the lists below, spelled as they stand. Nobody and nowhere else exists for this errand:`,
    'no sons, boys, wives, servants or guests who are not on the list, and no weddings or feasts.',
    'Fields a step does not use are "" (or any, none, 1, no entries). Plain words only: no stage directions, no line breaks.',
    '',
    'PLACES (id: what it is)',
    ...menu.places.map((p) => `- ${p.id}: ${q(p.what) || p.id.replace(/_/g, ' ')}`),
    '',
    'PEOPLE who live here now (name, trade; then, where the game knows it, what that one has been told of their own kin, in the game\'s words to them)',
    ...(menu.people.length ? menu.people.map((p) => `- ${q(p.name)}${p.trade ? `, ${q(p.trade)}` : ''}${kin[p.name] ? `. Their kin: "${q(kin[p.name]).replace(/"/g, "'")}"` : ''}`) : ['- nobody but you']),
    '',
    'STANDINGS an end can move (id: what it is, and how the newcomer stands now)',
    ...(menu.standings.length ? menu.standings.map((s) => `- ${s.id}${s.name ? `: ${q(s.name)}` : ''}${s.text ? ` (${q(s.text)})` : ''}`) : ['- none']),
    '',
    'NEWS an end can spread (key: what happens)',
    ...(menu.news.length ? menu.news.map((k) => `- ${k}: ${NEWS_WORDS[k] || k.replace(/_/g, ' ')}`) : ['- none']),
    '',
    'DEEDS',
    ...(menu.deeds.length ? menu.deeds.map((k) => `- ${k}: ${DEED_WORDS[k] || k.replace(/_/g, ' ')}`) : ['- none']),
  );
  if (menu.behind.length) out.push('', "What lies behind the newcomer in their own story so far (the game's sentences; tie the errand to it only where it comes naturally):", ...menu.behind.map((s) => `- ${q(s)}`));
  if (menu.before.length) out.push('', 'Errands already given to them, by their names. These are names and nothing more. Ask for something else:', ...menu.before.map((s) => `- "${q(s).replace(/"/g, "'")}"`));
  if (AGAIN[again]) out.push('', `Your answer before this one could not be used: ${AGAIN[again]} Write the errand anew and mind that.`);
  out.push('', 'Answer only by using the tool story_errand, once.');
  return out.join('\n');
}

// Plain words of a fitting length, cut at a word. '' when nothing usable is left (the game wants two letters in a row).
function words(value, max) {
  let s = cleanText(value, max * 6).replace(/\*[^*]*\*/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > max) {
    const head = s.slice(0, max);
    const space = head.lastIndexOf(' ');
    s = (space > max / 2 ? head.slice(0, space) : head).trim();
  }
  return /\p{L}\p{L}/u.test(s) ? s : '';
}

// Whole sentences of a fitting length: like words(), but what is too long is cut after its last whole sentence where there is
// one past the first third, so that nothing shown to the player stops in the middle of a thought. onCut() is told when it cut.
function sentences(value, max, onCut = () => {}) {
  const full = cleanText(value, max * 6).replace(/\*[^*]*\*/g, ' ').replace(/\s+/g, ' ').trim();
  const s = words(value, max);
  if (full.length <= max || !s) return s;
  onCut();
  const end = Math.max(s.lastIndexOf('. '), s.lastIndexOf('! '), s.lastIndexOf('? '));
  return end > max / 3 ? s.slice(0, end + 1) : s;
}

// The game has no seasons and no feasts of the year; an errand that speaks of them is asked for once more.
const SEASONS = /\b(snow|snows|frost|winter|midwinter|summer|midsummer|autumn|yule)\b/i;

// What the AI wrote, made into the game's form. Anything not on the menu and the whole errand is void: half an errand is
// never run. -> { ok: true, errand, shape, flaws } | { ok: false, why } (why and flaws: fixed keys, for the log and for the
// second asking; an errand with flaws can be run, but a better one is worth one more asking)
export function sanitizeStoryErrand(input, menu) {
  const F = ERRAND_FORM;
  const no = (why) => ({ ok: false, why });
  if (!isPlainObject(input)) return no('no_errand');
  const places = new Set(menu.places.map((p) => p.id));
  const names = new Set([menu.from.name, ...menu.people.map((p) => p.name)]);
  const standings = new Set(menu.standings.map((s) => s.id));
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  // A name as the list has it. "Frode the farmer" and "frode" are Frode when nobody else on the list begins so.
  const person = (v) => {
    const given = str(v);
    if (names.has(given) || !given) return given;
    const low = given.toLowerCase();
    const fits = [...names].filter((n) => low === n.toLowerCase() || (low.startsWith(n.toLowerCase()) && /[^\p{L}]/u.test(low[n.length])));
    return fits.length === 1 ? fits[0] : given;
  };

  // mute: somebody whose words are left out here (the asker, after a step that was not done before them: those words are the
  // asking over again, and the asking is in the blurb)
  const flaws = new Set();
  const lines = (v, mute = null) => {
    const out = [];
    for (const l of (Array.isArray(v) ? v : []).slice(0, F.lines)) {
      if (!isPlainObject(l)) continue;
      const who = person(l.who);
      const text = sentences(l.text, F.line, () => flaws.add('line_long'));
      // (words from somebody who is not on the list are left out; the errand stands without them)
      if (text && (who === '' || names.has(who)) && who !== mute) out.push({ who, text });
    }
    return out.length ? out : undefined;
  };
  const ending = (v) => {
    const out = {};
    if (!isPlainObject(v)) return out;
    const adds = {};
    for (const a of (Array.isArray(v.adds) ? v.adds : [])) {
      if (!isPlainObject(a) || !standings.has(a.standing) || !MOVES.includes(a.by)) continue;
      if (Object.keys(adds).length < F.adds || Object.hasOwn(adds, a.standing)) adds[a.standing] = a.by;
    }
    if (Object.keys(adds).length) out.adds = adds;
    if (typeof v.news === 'string' && menu.news.includes(v.news)) out.news = v.news;
    return out;
  };

  const title = words(input.title, F.title);
  const blurb = sentences(input.blurb, F.blurb, () => flaws.add('blurb_long'));
  const told = sentences(input.told, F.told);
  if (!title || !blurb || !told) return no('no_words');
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > F.steps) return no('bad_step_count');
  // The newcomer has just talked with the one who asks: an errand that opens with "talk with me" only says the asking twice.
  const asked = input.steps.length > 1 && isPlainObject(input.steps[0]) && input.steps[0].kind === 'talk' && person(input.steps[0].who) === menu.from.name
    ? input.steps.slice(1) : input.steps;

  const steps = [];
  for (const [i, s] of asked.entries()) {
    if (!isPlainObject(s) || !ERRAND_KINDS.includes(s.kind)) return no('bad_kind');
    const goal = words(s.goal, F.goal);
    if (!goal) return no('no_goal');
    const step = { kind: s.kind, goal };
    const hint = words(s.hint, F.hint);
    if (hint) step.hint = hint;
    const last = i === asked.length - 1;
    const beforeThem = last || (s.kind === 'talk' && person(s.who) === menu.from.name);
    const say = lines(s.say, beforeThem ? null : menu.from.name);
    if (say) step.say = say;
    // What came of a step is the story: a talk where the one talked with says nothing, or a search that shows nothing, leaves
    // the next step leaning on something the newcomer never saw. (Looked at after the step's own ids, below.)
    const empty = s.kind === 'talk' ? (!(say || []).some((l) => l.who === person(s.who)) && (Array.isArray(s.say) && s.say.length ? 'talk_unanswered' : 'talk_no_lines'))
      : (s.kind === 'go' || s.kind === 'look' || s.kind === 'watch') ? (!say && 'step_shows_nothing') : false;
    const place = str(s.place);

    if (s.kind === 'go') {
      if (!places.has(place)) return no('bad_place');
      if (empty) return no(empty);
      step.place = place;
      if (s.when === 'day' || s.when === 'night') step.when = s.when;
    } else if (s.kind === 'talk') {
      if (!names.has(person(s.who))) return no('bad_person');
      if (empty) return no(empty);
      step.who = person(s.who);
    } else if (s.kind === 'watch') {
      if (!places.has(place)) return no('bad_place');
      if (s.until !== 'day' && s.until !== 'night') return no('bad_until');
      if (empty) return no(empty);
      step.place = place;
      step.until = s.until;
      const press = words(s.press, F.press);
      if (press) step.press = press;
    } else if (s.kind === 'look') {
      if (!places.has(place)) return no('bad_place');
      const press = words(s.press, F.press);
      if (!press) return no('no_press');
      if (empty) return no(empty);
      step.place = place;
      step.press = press;
    } else if (s.kind === 'deed') {
      if (!menu.deeds.includes(str(s.deed))) return no('bad_deed');
      step.deed = str(s.deed);
      step.count = isInt(s.count, 1, F.count) ? s.count : 1;
    } else {
      if (!last) return no('choice_not_last');
      if (place !== '') {
        if (!places.has(place)) return no('bad_place');
        step.place = place;
      }
      const prompt = words(s.prompt, F.prompt);
      if (!prompt) return no('no_prompt');
      step.prompt = prompt;
      const options = [];
      for (const o of (Array.isArray(s.options) ? s.options : []).slice(0, F.options)) {
        const text = isPlainObject(o) ? words(o.text, F.option) : '';
        if (!text) return no('bad_option');
        const option = { text, ends: ending(o.ends) };
        const osay = lines(o.say);
        if (osay) option.say = osay;
        options.push(option);
      }
      if (options.length < 2) return no('too_few_options');
      step.options = options;
    }
    steps.push(step);
  }

  const errand = { title, blurb, told, steps };
  if (steps.at(-1).kind !== 'choice') errand.ends = ending(input.ends);
  if (SEASONS.test(JSON.stringify(errand))) flaws.add('seasons');
  return { ok: true, errand, shape: steps.map((s) => s.kind).join(','), flaws: [...flaws] };
}

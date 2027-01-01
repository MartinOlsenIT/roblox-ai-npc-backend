// What somebody is up to today (src/whims.js), and what they do for the fun of it (PASTIMES in src/minds.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WHIMS, HIGH_WHIMS, whimOf, whimLines, moodOf, moodLines, MOOD_HOURS } from '../src/whims.js';
import { PASTIMES, validateThinkRequest, buildThinkContent, sanitizeThought, npcThinkTool } from '../src/minds.js';
import { DEEDS } from '../src/deeds.js';
import { sanitizeTalk, planLines, stepWords, readPlanScene, npcReplyTool } from '../src/errands.js';

const id = (n) => `villager_${n}`;
const others = ['Solveig', 'Ketil', 'Trygve'];

test('a whim lasts the day, is another the next, and leaves no hole in the words', () => {
  const a = { npcId: id('Bjarni'), others };
  assert.equal(whimOf({ ...a, day: 4 }), whimOf({ ...a, day: 4 }));
  const seen = new Set();
  let none = 0;
  for (let day = 0; day < 400; day++) {
    const w = whimOf({ ...a, day });
    if (w) seen.add(w); else none += 1;
    assert.ok(!/[{}]/.test(w), w);
    const high = whimOf({ ...a, day, lord: 'Buri' });
    assert.ok(!/[{}]/.test(high) && !high.includes('undefined'), high);
    const alone = whimOf({ npcId: id('Bjarni'), day });
    assert.ok(!/[{}]/.test(alone) && !alone.includes('undefined'), alone);
  }
  // (one raised to a god does not come with the same jest each time)
  const jests = new Set();
  for (let day = 0; day < 400; day++) { const w = whimOf({ ...a, day, lord: 'Buri' }); if (w.includes('a jest about')) jests.add(w); }
  assert.ok(jests.size >= 6, [...jests].join('\n'));
  assert.ok(seen.size > WHIMS.length * 0.8, `only ${seen.size} different`);
  assert.ok(none > 60 && none < 180, `${none} days of 400 without one`);
  // (not everybody the same one on the same day)
  const day9 = others.concat('Bjarni', 'Thora', 'Leif', 'Signe', 'Ylva', 'Grim', 'Yrsa').map((n) => whimOf({ npcId: id(n), day: 9, others }));
  assert.ok(new Set(day9).size >= 6, day9.join('\n'));
  for (const w of [...WHIMS, ...HIGH_WHIMS]) assert.ok(w.length < 260 && w.startsWith('You '), w);
  assert.deepEqual(whimLines('You hum.', { grave: true }), []);
  assert.deepEqual(whimLines(''), []);
  assert.ok(whimLines('You hum.', { talk: true })[0].includes('You hum. Let it colour'));
});

const thinkScene = (extra) => validateThinkRequest({ sessionId: 's_7_1', playerId: '7', npcId: id('Bjarni'), scene: { place: 'the_well', places: ['the_well'], people: ['7', id('Ketil')], gameDay: 4, hour: 12, near: true, weather: 'clear', sights: [], acts: true, eyes: true, ...extra } });
const act = (deed, who = 'nobody', say = 'Hey ho!') => ({ do: 'act', at: 'here', with: who, say, reply: '', about: 'nobody', deed, power: 'none' });

test('villagers sing, dance and wrestle when the game can show it', () => {
  assert.equal(thinkScene({ pastimes: 'yes' }).ok, false);
  const { value } = thinkScene({ pastimes: true });
  const clean = (steps, scene = value.scene) => sanitizeThought({ thought: 'x', mood: 'happy', steps, pray_to: 'nobody', pray_for: 'nothing', prayer: '' },
    { scene, playerId: '7', listeners: [id('Ketil')], canPray: true }).steps.map((s) => [s.do, s.deed || null, s.with]);
  assert.deepEqual(clean([act('sing'), act('wrestle', id('Ketil')), act('prank', 'the_newcomer')]), [['act', 'sing', null], ['act', 'wrestle', id('Ketil')], ['act', 'prank', '7']]);
  // (a bout needs somebody who is there; an older game is asked for nothing it cannot show)
  assert.deepEqual(clean([act('wrestle'), act('wrestle', id('Leif'))]), [['stroll', null, null]]);
  assert.deepEqual(clean([act('sing')], thinkScene({}).value.scene), [['watch', null, null]]);
  const content = (scene, whim = 'You hum.') => buildThinkContent({ scene, playerId: '7', people: [{ id: id('Ketil'), name: 'Ketil' }], memories: [], mind: null, faith: {}, prayers: [], canPray: true, whim });
  assert.ok(content(value.scene).includes('people make their own fun') && content(value.scene).includes('WHAT YOU ARE UP TO TODAY. You hum.'));
  assert.ok(!content(thinkScene({}).value.scene).includes('people make their own fun'));
  // (nobody hums beside a body)
  const grave = thinkScene({ pastimes: true, sights: [{ what: 'saw_killing', who: '7' }] });
  assert.equal(grave.ok, true);
  assert.ok(!content(grave.value.scene).includes('WHAT YOU ARE UP TO'));
  // Now and then the mood is on them for one, never at night, and not when something was just done in front of them.
  const inMood = (scene) => buildThinkContent({ scene, playerId: '7', people: [], memories: [], mind: null, faith: {}, prayers: [], canPray: true, mood: 'sing' });
  assert.ok(inMood(value.scene).includes('THE MOOD IS ON YOU just now to sing') && !inMood(thinkScene({}).value.scene).includes('THE MOOD IS ON YOU'));
  assert.ok(!inMood(grave.value.scene).includes('THE MOOD IS ON YOU'));
  const moods = [];
  for (let day = 0; day < 100; day++) for (let hour = 0; hour < 24; hour++) moods.push([hour, moodOf({ npcId: id('Bjarni'), day, hour, somebody: day % 2 === 0 })]);
  const had = moods.filter((m) => m[1]);
  assert.ok(had.every(([h]) => h >= 7 && h <= 22) && Math.abs(had.length - 1600 / MOOD_HOURS) < 80, String(had.length));
  assert.deepEqual([...new Set(had.map((m) => m[1]))].sort(), [...PASTIMES].sort());
  for (const p of PASTIMES) assert.equal(moodLines(p).length, 1, p);
  assert.equal(['wrestle', 'prank'].includes(moodOf({ npcId: id('Bjarni'), day: 1, hour: 12 })), false);
  for (const p of PASTIMES) {
    assert.ok(DEEDS[p] && DEEDS[p].weight <= 3, p);
    for (const tool of [npcThinkTool(), npcReplyTool()]) assert.ok(tool.input_schema.properties.pastime.enum.includes(p) && tool.input_schema.required.includes('pastime'));
  }
  // The answer has a question of its own for it, and what is answered there is done first.
  const fun = (more, scene = value.scene) => sanitizeThought({ thought: 'x', mood: 'happy', pray_to: 'nobody', pray_for: 'nothing', prayer: '', steps: [], ...more },
    { scene, playerId: '7', listeners: [id('Ketil')], known: [id('Ketil'), id('Leif')], canPray: true }).steps.map((s) => [s.do, s.deed || null, s.with, s.say]);
  const dare = 'Ketil, come wrestle me!';
  const talk = { do: 'talk_to', at: 'here', with: id('Ketil'), say: dare, reply: 'Ha!', about: 'nobody', deed: 'none', power: 'none' };
  assert.deepEqual(fun({ pastime: 'sing', pastime_with: 'nobody', pastime_words: 'Hey ho!', steps: [talk] }), [['act', 'sing', null, 'Hey ho!'], ['talk_to', null, id('Ketil'), dare]]);
  // (a bout: a name instead of an id, or nobody at all, is still the one who stands there; the same words are not said twice)
  for (const who of ['Ketil', id('Ketil'), 'nobody', '']) assert.deepEqual(fun({ pastime: 'wrestle', pastime_with: who, pastime_words: dare, steps: [talk] }), [['act', 'wrestle', id('Ketil'), dare]], who);
  assert.deepEqual(fun({ pastime: 'wrestle', pastime_with: id('Leif'), pastime_words: dare, steps: [talk] }), [['stroll', null, null, '']]);
  assert.deepEqual(fun({ pastime: 'none', pastime_with: 'nobody', pastime_words: '', steps: [{ ...talk, with: 'ketil' }] }), [['talk_to', null, id('Ketil'), dare]]);
  // (one who wrestles somebody does not go over to dare them to it afterwards)
  assert.deepEqual(fun({ pastime: 'wrestle', pastime_with: id('Ketil'), pastime_words: 'Hold still!', steps: [talk] }), [['act', 'wrestle', id('Ketil'), 'Hold still!']]);
  // (a song may be longer than a remark, and it never breaks off in the middle of a line)
  const song = 'Water in the well is cold and deep, the watch at the gate must not fall asleep; night comes creeping, the bell rings three, stranger, tell me what you have to see.';
  assert.equal(fun({ pastime: 'sing', pastime_words: song })[0][3], song);
  const long = fun({ pastime: 'sing', pastime_words: `${song} ${song}` })[0][3];
  assert.ok(long.length > song.length && long.length <= 240 && /[a-z][.!?]$/.test(long) && !long.endsWith('...'), long);
  // (an older game cannot show it)
  assert.deepEqual(fun({ pastime: 'sing', pastime_with: 'nobody', pastime_words: 'Hey ho!', steps: [talk] }, thinkScene({}).value.scene), [['talk_to', null, id('Ketil'), dare]]);
  // The mood is the last thing they are told before they answer.
  assert.ok(inMood(value.scene).split('\n').at(-3).startsWith('THE MOOD IS ON YOU'));
});

test('what one of the court is up to toward their lord waits while they cannot go to them', () => {
  const told = (will) => {
    const { value } = thinkScene({ own: { under: 'thor', as: 'god', title: 'the Wind of Heaven', powers: [{ id: 'gust', does: 'a gust of wind', on: 'place' }], will } });
    return buildThinkContent({ scene: value.scene, playerId: '7', people: [], memories: [], mind: null, faith: {}, prayers: [], canPray: true, whim: 'You have a jest. Thor must hear it.' });
  };
  assert.ok(told(['seek_lord']).includes('You have a jest') && !told(['power']).includes('You have a jest'));
});

test('asked for a song in a talk, they sing', () => {
  const plan = readPlanScene({ plan: true, places: [], people: [], acts: true, pastimes: true });
  assert.equal(readPlanScene({ plan: true, pastimes: 1 }), null);
  const out = sanitizeTalk({ say: 'Listen, then!', action: 'none', regard: 'same', then: [act('sing')] }, { scene: plan, playerId: '7', who: '7', listeners: [], known: [] });
  assert.deepEqual(out.then.map((s) => [s.do, s.deed]), [['act', 'sing']]);
  // (asked for as a step it was left out, live: now it is a question of its own)
  const asked = (more, scene = plan) => sanitizeTalk({ say: 'Here is a little one.', action: 'none', regard: 'same', pastime: 'sing', pastime_words: 'Hey ho, the river!', then: [], ...more }, { scene, playerId: '7', who: '7', listeners: [], known: [] })
    .then.map((s) => [s.do, s.deed, s.with, s.say]);
  assert.deepEqual(asked({}), [['act', 'sing', '7', 'Hey ho, the river!']]);
  assert.deepEqual(asked({ pastime: 'wrestle' }), [['act', 'wrestle', '7', 'Hey ho, the river!']]);
  assert.deepEqual(asked({ pastime: 'none' }), []);
  // (told to wrestle somebody else, seen in the game: the bout was always with the one who spoke, and with a god there is none)
  const bout = (whom, who = '7') => sanitizeTalk({ say: 'Come on, then!', action: 'none', regard: 'same', pastime: 'wrestle', pastime_with: whom, pastime_words: 'Hold still!', then: [] },
    { scene: { ...plan, people: [id('Ketil')] }, playerId: '7', who, listeners: [id('Ketil')], known: [id('Ketil'), id('Leif')] }).then.map((s) => [s.deed, s.with]);
  for (const who of ['7', 'thor']) {
    for (const whom of ['Ketil', id('Ketil')]) assert.deepEqual(bout(whom, who), [['wrestle', id('Ketil')]], `${whom} for ${who}`);
    assert.deepEqual(bout(id('Leif'), who), [], 'not one who is far off');
  }
  assert.deepEqual(bout('nobody'), [['wrestle', '7']]);
  assert.deepEqual(bout('nobody', 'thor'), [['boast', null]], 'nobody lays hands on a god: it stays at big words');
  assert.deepEqual(asked({ pastime_with: id('Ketil') }), [['act', 'sing', '7', 'Hey ho, the river!']]);
  const told = (who) => planLines({ scene: plan, playerId: '7', who }).join(' ');
  assert.ok(told('thor').includes('lays hands on the god') && !told('7').includes('lays hands on the god'));
  assert.deepEqual(asked({ action: 'refuse' }), []);
  assert.deepEqual(asked({}, { ...plan, pastimes: false }), []);
  assert.deepEqual(asked({}, { ...plan, bound: 'god' }), []);
  assert.equal(stepWords(out.then[0], () => 'x'), 'sing');
  assert.equal(stepWords({ do: 'act', deed: 'wrestle', with: id('Ketil') }, () => 'Ketil'), 'wrestle with Ketil');
  assert.ok(planLines({ scene: plan, playerId: '7', who: '7' }).some((l) => l.includes('You can also sing')));
  assert.ok(!planLines({ scene: { ...plan, pastimes: false }, playerId: '7', who: '7' }).some((l) => l.includes('You can also sing')));
});

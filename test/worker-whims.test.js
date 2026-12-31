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
    for (const tool of [npcThinkTool().input_schema.properties.steps, npcReplyTool().input_schema.properties.then]) assert.ok(tool.items.properties.deed.enum.includes(p));
  }
});

test('asked for a song in a talk, they sing', () => {
  const plan = readPlanScene({ plan: true, places: [], people: [], acts: true, pastimes: true });
  assert.equal(readPlanScene({ plan: true, pastimes: 1 }), null);
  const out = sanitizeTalk({ say: 'Listen, then!', action: 'none', regard: 'same', then: [act('sing')] }, { scene: plan, playerId: '7', who: '7', listeners: [], known: [] });
  assert.deepEqual(out.then.map((s) => [s.do, s.deed]), [['act', 'sing']]);
  assert.equal(stepWords(out.then[0], () => 'x'), 'sing');
  assert.equal(stepWords({ do: 'act', deed: 'wrestle', with: id('Ketil') }, () => 'Ketil'), 'wrestle with Ketil');
  assert.ok(planLines({ scene: plan, playerId: '7', who: '7' }).some((l) => l.includes('You can also sing')));
  assert.ok(!planLines({ scene: { ...plan, pastimes: false }, playerId: '7', who: '7' }).some((l) => l.includes('You can also sing')));
});

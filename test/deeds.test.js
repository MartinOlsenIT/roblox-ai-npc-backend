// What somebody can be seen to do, and how it is told (src/deeds.js, src/powers.js). No database, no Claude.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEEDS, DEED_KINDS, HOWS, deedOf, deedLine, deedMemory, deedShakes, reflexTable } from '../src/deeds.js';
import { POWERS, UNSEEN } from '../src/powers.js';

const NAMES = { thor: 'Thor', odin: 'Odin', villager_Ketil: 'Ketil', villager_Gudrun: 'Gudrun', 4242: 'the newcomer' };
const nameOf = (id) => NAMES[id] || id;

test('every deed and every power has a kind, a weight and words that fit a sentence', () => {
  for (const [key, d] of Object.entries(DEEDS)) {
    assert.ok(DEED_KINDS.includes(d.kind), key);
    assert.ok(Number.isInteger(d.weight) && d.weight >= 1 && d.weight <= 10, key);
    assert.ok(d.did.split('{whom}').length <= 2 && !/[<>]/.test(d.did) && /^[a-z]/.test(d.did) && !/\.$/.test(d.did), key);
  }
  for (const [key, p] of Object.entries(POWERS)) {
    assert.ok(DEED_KINDS.includes(p[0]), key);
    assert.ok(Number.isInteger(p[1]) && p[1] >= 1 && p[1] <= 10, key);
    assert.ok(p[2].split('{whom}').length <= 2 && !/[<>]/.test(p[2]) && /^[a-z]/.test(p[2]) && !/\.$/.test(p[2]), key);
    assert.ok(p[3] === undefined || /^(with|by) /.test(p[3]), key);
    assert.equal(UNSEEN.has(key), false, `${key} is both seen and unseen`);
    // What a villager is told never says what the game calls the power, or what it does to "foes" or "the blood".
    assert.equal(/\b(foes?|studs?|seconds|the blood)\b/.test(p[2]), false, key);
  }
  for (const how of Object.values(HOWS)) assert.match(how, /^(with|by) /);
});

test('what was seen is told with who did it, to whom, and by what means', () => {
  const see = (over) => deedLine({ what: 'saw_deed', who: 'thor', ...over }, nameOf);
  assert.equal(see({ deed: 'kill', whom: 'villager_Ketil', power: 'lightning' }), 'You saw it with your own eyes, just now: Thor killed Ketil with lightning out of the sky.');
  assert.equal(see({ deed: 'kill', whom: 'villager_Ketil', how: 'fists', power: 'lightning' }), 'You saw it with your own eyes, just now: Thor killed Ketil with bare hands.');
  assert.equal(see({ deed: 'kill' }), 'You saw it with your own eyes, just now: Thor killed somebody.');
  assert.equal(see({ deed: 'power', power: 'goats' }), 'You saw it with your own eyes, just now: Thor drove a chariot drawn by two goats across the sky, with hail under the wheels.');
  assert.equal(see({ deed: 'power', power: 'lift', whom: 'villager_Gudrun' }), 'You saw it with your own eyes, just now: Thor lifted Gudrun off the ground with one hand, as one lifts a child.');
  assert.equal(deedLine({ what: 'saw_deed', deed: 'set_fire' }, nameOf), 'You saw it with your own eyes, just now: Somebody set fire to a house.');
  assert.equal(deedLine({ what: 'was_done', who: '4242', deed: 'piss_on' }, nameOf), 'It was done to YOU, just now: the newcomer pissed on you.');
});

test('a power without words is still something no human can do, and one nobody can see is not told', () => {
  assert.equal(deedLine({ what: 'saw_deed', who: 'thor', deed: 'power', power: 'made_next_year' }, nameOf), 'You saw it with your own eyes, just now: Thor did something no human can do.');
  assert.equal(deedLine({ what: 'saw_deed', who: 'thor', deed: 'power' }, nameOf), 'You saw it with your own eyes, just now: Thor did something no human can do.');
  assert.equal(deedOf({ deed: 'power', power: 'lore' }), null);
  assert.equal(deedLine({ what: 'saw_deed', who: 'odin', deed: 'power', power: 'lore' }, nameOf), '');
  for (const deed of ['fly_to_the_moon', 'constructor', '__proto__', undefined]) {
    assert.equal(deedOf({ deed }), null);
    assert.equal(deedMemory({ what: 'saw_deed', deed }, nameOf), null);
  }
  assert.equal(deedOf({ deed: 'kill', how: 'constructor', power: 'toString' }).means, '');
});

test('it stays as a memory in their own words, and what is done to oneself weighs more', () => {
  assert.deepEqual(deedMemory({ what: 'saw_deed', who: '4242', deed: 'piss_on', whom: 'villager_Gudrun' }, nameOf), {
    about: '4242', eventType: 'saw_deed', mood: 'angry', importance: 8, note: 'I saw it myself: the newcomer pissed on Gudrun.',
  });
  assert.deepEqual(deedMemory({ what: 'was_done', who: '4242', deed: 'piss_on' }, nameOf), {
    about: '4242', eventType: 'done_to_me', mood: 'angry', importance: 9, note: 'It was done to me: the newcomer pissed on me.',
  });
  const made = deedMemory({ what: 'saw_deed', who: 'odin', deed: 'power', power: 'makefolk' }, nameOf);
  assert.equal(made.note, 'I saw it myself: Odin gave breath to two logs, and a man and a woman got up alive.');
  assert.equal(made.importance, 10);
  assert.equal(deedMemory({ what: 'was_done', who: 'thor', deed: 'kill' }, nameOf).importance, 10);
  assert.equal(deedMemory({ what: 'saw_deed', deed: 'dance' }, nameOf).about, 'someone');
  // A name can never bring a tag into a memory.
  assert.equal(/[<>]/.test(deedMemory({ what: 'saw_deed', who: 'x', deed: 'kill', whom: 'y' }, () => '<b>Ketil</b>').note), false);
});

test('a killing or a great wonder shakes, a shove does not', () => {
  assert.equal(deedShakes({ deed: 'kill' }), true);
  assert.equal(deedShakes({ deed: 'power', power: 'lightning' }), true);
  assert.equal(deedShakes({ deed: 'shove' }), false);
  assert.equal(deedShakes({ deed: 'power', power: 'belt' }), false);
  assert.equal(deedShakes({ deed: 'nothing_known' }), false);
});

test('the game gets a table of how each deed and power strikes those who see it', () => {
  const t = reflexTable();
  assert.deepEqual(t.deeds.kill, ['horror', 10]);
  assert.deepEqual(t.powers.lightning, ['wonder', 9]);
  assert.ok(t.unseen.includes('lore') && !t.unseen.includes('lightning'));
  assert.equal(Object.keys(t.powers).length + t.unseen.length, Object.keys(POWERS).length + UNSEEN.size);
});

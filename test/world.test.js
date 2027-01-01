import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSystem } from '../src/lib.js';
import { WORLD_BOOK, ROLE_KNOWLEDGE, VAMPIRE_BOOK, GODS, PLACES } from '../src/world.js';

const tomas = { name: 'Ketil', kind: 'mortal', core: { job: 'net mender' } };
const aud = { name: 'Aud', kind: 'mortal', core: { job: 'weaver', role: 'weaver' } };
const everything = [WORLD_BOOK, VAMPIRE_BOOK, ...Object.values(ROLE_KNOWLEDGE)].join('\n');

test('every character gets the same world, to the letter', () => {
  const [a] = buildSystem(tomas);
  const [b] = buildSystem(aud);
  assert.equal(a.text, b.text);
  assert.ok(a.text.includes(WORLD_BOOK));
});

test('the shared part is marked for reuse, and nothing personal is in it', () => {
  const [shared, own] = buildSystem(aud);
  assert.deepEqual(shared.cache_control, { type: 'ephemeral' });
  assert.equal(shared.text.includes('Aud'), false);
  assert.match(own.text, /You are Aud/);
  assert.equal(own.cache_control, undefined);
});

test('the world is Norway, and nothing of Dracula is left', () => {
  assert.match(WORLD_BOOK, /Norway/);
  assert.equal(/carpath|transylvan|stoker|dracula|boyar|voivode|count dra/i.test(buildSystem(tomas)[0].text), false);
});

test('no king who came later and no thing that did not exist yet', () => {
  assert.equal(/olaf|olav|potato|coffee|tobacco|parish|the year \d/i.test(everything), false);
});

test('a role adds its own knowledge, an unknown role adds nothing', () => {
  assert.ok(buildSystem(aud)[1].text.includes(ROLE_KNOWLEDGE.weaver));
  const odd = buildSystem({ ...aud, core: { job: 'weaver', role: 'constructor' } })[1].text;
  assert.equal(/function|object/i.test(odd), false);
});

test('the role key itself is not shown as a fact about the character', () => {
  assert.equal(/- role:/.test(buildSystem(aud)[1].text), false);
});

test('only vampires are told how the blood works', () => {
  assert.equal(buildSystem(tomas).some((b) => b.text.includes(VAMPIRE_BOOK)), false);
  assert.ok(buildSystem({ ...tomas, kind: 'vampire' })[1].text.includes(VAMPIRE_BOOK));
});

test('villagers do not know the word vampire', () => {
  assert.match(WORLD_BOOK, /do not know the word "vampire"/);
  assert.equal(/vampire/i.test(buildSystem(tomas)[1].text), false);
});

test('gods and places have the names the game can show', () => {
  assert.deepEqual(Object.keys(GODS), ['thor', 'odin', 'frey', 'freyja', 'njord', 'heimdall', 'loki', 'white_christ']);
  for (const name of Object.values(PLACES)) assert.ok(WORLD_BOOK.includes(name), name);
});

test('what a character is, believes and hides is not overruled by the common book', () => {
  assert.match(WORLD_BOOK, /your past, your faith and your secrets is true for you/);
  assert.match(WORLD_BOOK, /For the country, the time and the customs, this book is right/);
});

test('no vampire is told that they know where the First is, and none may make it up', () => {
  assert.match(VAMPIRE_BOOK, /Who the First is, and where, you do not know/);
  assert.match(VAMPIRE_BOOK, /Never make up anything about the First/);
  assert.equal(/the First/.test(WORLD_BOOK), false);
});

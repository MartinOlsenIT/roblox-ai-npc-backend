// One who has been raised to a god knows what they are, who raised them and what their own powers are, and answers
// their lord's command with a deed (src/own.js). Run against the real Worker in Miniflare, with a stand-in for Claude.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';
import { readOwn, ownLines, ownStep, foesNowLines, NOTHING, FOES } from '../src/own.js';
import { SKY_NAME } from '../src/lore.js';

const SECRET = 'test-game-secret';
const SCHEMA = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const THOUGHT = { thought: 'The wind is mine.', mood: 'calm', steps: [], pray_to: 'nobody', pray_for: 'nothing', prayer: '' };
let mf;
let calls = [];
let answer = () => null;

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'test-db-own' },
    bindings: { GAME_SECRET: SECRET, ADMIN_TOKEN: 'x', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', THINK_COOLDOWN_MS: '0', KEPT_SECONDS: '0' },
    outboundService: async (request) => {
      const body = await request.json();
      calls.push(body);
      const name = body.tool_choice.name;
      const input = answer(name, body) || (name === 'npc_think' ? THOUGHT : { say: 'As you will.', action: 'none', regard: 'same', then: [] });
      return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name, input }], usage: { input_tokens: 700, output_tokens: 200 } });
    },
  }));
  const db = await mf.getD1Database('DB');
  const statements = SCHEMA
    .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
    .split(';').map((x) => x.trim()).filter(Boolean);
  for (const sql of statements) await db.prepare(sql).run();
  for (const world of [SKY, PLAIN]) {
    for (const name of ['Bjarni', 'Solveig', 'Ketil']) {
      const r = await post('/npc/register', { ...world, npcId: id(name), name, kind: 'mortal', core: { job: 'farmer' } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
  }
});
after(async () => { if (mf) await mf.dispose(); });

const SKY = { sessionId: 's_7_1_sky', playerId: '7' };
const PLAIN = { sessionId: 's_7_1', playerId: '7' };
const id = (name) => `villager_${name}`;
async function post(path, body) {
  const r = await mf.dispatchFetch(`http://backend.test${path}`, { method: 'POST', headers: { 'x-game-secret': SECRET, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const WIND = [
  { id: 'vindr_gust', name: 'Gust', does: 'throws one foe back with a wall of wind', on: 'foe' },
  { id: 'vindr_lift', name: 'Fair wind', does: 'lays a fair wind at the back of one of the living, who then runs twice as fast', on: 'living' },
  { id: 'vindr_calm', does: 'stills the air over a place', on: 'place' },
];
const OWN = { under: 'sky', title: 'god of the wind', powers: WIND };
const scene = (extra = {}) => ({ place: 'gimle_council_room', targets: [], gameDay: 4, plan: true, places: ['the_well'], people: [], folk: [id('Solveig'), id('Ketil')], ...extra });
const talk = (world, name, message, extra = {}, sceneExtra = {}) => post('/npc/message', { ...world, npcId: id(name), message, scene: scene(sceneExtra), ...extra });
const last = () => calls.at(-1).messages.at(-1).content;
const step = (s) => ({ do: 'stroll', at: 'here', with: 'nobody', say: '', reply: '', about: 'nobody', deed: 'none', power: 'none', ...s });

test('what the game says of them is read strictly, and nothing typed gets through as a key', () => {
  assert.equal(readOwn({}), NOTHING);
  assert.deepEqual(readOwn({ own: OWN }, 'sky').powers.map((p) => [p.id, p.on]), [['vindr_gust', 'foe'], ['vindr_lift', 'living'], ['vindr_calm', 'place']]);
  assert.equal(readOwn({ own: { under: 'nobody_known', title: 'x' } }).under, '');
  assert.equal(readOwn({ own: { title: '<b>god</b> of the wind' } }).title, 'bgod/b of the wind');
  for (const bad of ['god', 7, { under: 7 }, { powers: 'gust' }, { powers: [{ id: 'a b', does: 'x' }] }, { powers: [{ id: 'a' }] }, { powers: new Array(9).fill({ id: 'a', does: 'x' }) }, { order: 'guard' }, { order: { what: 'guard', on: 'a b' } }]) {
    assert.equal(readOwn({ own: bad }), null, JSON.stringify(bad));
  }
  assert.deepEqual(readOwn({ own: { ...OWN, order: { what: 'guard', on: id('Solveig') } } }, 'sky').order, { what: 'guard', on: id('Solveig'), power: null });
  assert.equal(readOwn({ own: { ...OWN, order: { what: 'dance' } } }).order, null);
  assert.equal(readOwn({ own: { ...OWN, foes: 2 } }, 'sky').foes, 2);
  assert.equal(readOwn({ own: OWN }, 'sky').foes, null);
  assert.equal(readOwn({ own: { ...OWN, foes: -1 } }), null);
  assert.ok(ownLines(readOwn({ own: { ...OWN, foes: 2 } }, 'sky'), {}).some((l) => l.startsWith('FOES. 2 foes of your lord are in sight')));
  assert.ok(ownLines(readOwn({ own: { ...OWN, foes: 0 } }, 'sky'), {}).includes('FOES. No foe is in sight of you now.'));
  assert.deepEqual(ownLines(NOTHING, {}), []);
});

test('the steps of their own: only a real power, a real villager, and a foe only on the lord\'s word', () => {
  const own = readOwn({ own: OWN }, 'sky');
  assert.equal(own.under, 'sky');
  assert.equal(readOwn({ own: OWN }, '').under, '');
  const ctx = (lord) => ({ own, lord, who: 'sky', known: [id('Solveig')], at: null, plain: { at: null, with: 'sky', say: '', reply: '', about: null } });
  assert.equal(ownStep({ do: 'guard', with: id('Solveig') }, { ...ctx(false), partner: id('Solveig') }).with, id('Solveig'));
  assert.equal(ownStep({ do: 'guard', with: 'sky' }, { ...ctx(false), partner: 'sky' }).with, 'sky');
  // (naming the player behind the shape is naming the one spoken with)
  assert.equal(ownStep({ do: 'guard', with: 'the_newcomer' }, { ...ctx(false), partner: '7', playerId: '7' }).with, 'sky');
  assert.equal(ownStep({ do: 'power', power: 'vindr_lift', with: 'the_newcomer' }, { ...ctx(false), partner: '7', playerId: '7' }).with, 'sky');
  // (a place can be watched over)
  assert.deepEqual(ownStep({ do: 'guard', with: 'nobody', at: 'the_well' }, { ...ctx(false), at: 'the_well', partner: 'nobody' }), { do: 'guard', at: 'the_well', with: null, say: '', reply: '', about: null });
  assert.equal(ownStep({ do: 'guard', with: 'nobody', at: 'here' }, { ...ctx(false), partner: 'nobody' }).at, null);
  assert.equal(ownStep({ do: 'guard', with: 'nobody', at: 'the_moon' }, { ...ctx(false), partner: 'nobody' }), null);
  assert.equal(ownStep({ do: 'guard', with: 'villager_Nobody' }, { ...ctx(true), partner: 'villager_Nobody' }), null);
  assert.equal(ownStep({ do: 'strike', with: id('Solveig') }, { ...ctx(false), partner: id('Solveig') }), null);
  assert.equal(ownStep({ do: 'strike', with: id('Solveig') }, { ...ctx(true), partner: id('Solveig') }).with, id('Solveig'));
  assert.equal(ownStep({ do: 'strike', with: 'sky' }, { ...ctx(true), partner: 'sky' }), null);
  assert.equal(ownStep({ do: 'strike', with: FOES }, { ...ctx(true), partner: FOES }).with, FOES);
  assert.equal(ownStep({ do: 'power', power: 'thunder', with: id('Solveig') }, { ...ctx(true), partner: id('Solveig') }), null);
  assert.equal(ownStep({ do: 'power', power: 'vindr_gust', with: id('Solveig') }, { ...ctx(false), partner: id('Solveig') }), null);
  assert.deepEqual(ownStep({ do: 'power', power: 'vindr_gust', with: FOES }, { ...ctx(true), partner: FOES }), { do: 'power', at: null, with: FOES, say: '', reply: '', about: null, power: 'vindr_gust' });
  assert.equal(ownStep({ do: 'power', power: 'vindr_lift', with: 'sky' }, { ...ctx(false), partner: 'sky' }).with, 'sky');
  assert.equal(ownStep({ do: 'power', power: 'vindr_calm', with: 'nobody' }, { ...ctx(false), at: 'the_well', partner: 'nobody' }).at, 'the_well');
  assert.equal(ownStep({ do: 'guard', with: 'sky' }, { ...ctx(true), own: NOTHING, partner: 'sky' }), null);
});

test('a god under the sky god knows what they are, and does what their lord tells them', async () => {
  calls = [];
  answer = (name) => (name === 'npc_reply' ? { say: 'She will come to no harm, lord.', action: 'none', regard: 'same', then: [
    step({ do: 'guard', with: id('Solveig') }), step({ do: 'power', power: 'vindr_gust', with: 'foes' }), step({ do: 'power', power: 'made_up', with: id('Ketil') }), step({ do: 'strike', with: id('Ketil') }),
  ] } : null);
  const r = await talk(SKY, 'Bjarni', 'Watch over Solveig, and strike Ketil down.', { speaker: 'sky' }, { own: OWN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const said = last();
  assert.ok(said.includes(`It was ${SKY_NAME} who raised you`) && said.includes('you are god of the wind') && said.includes('they are your lord'), said.slice(0, 900));
  assert.ok(said.includes('- vindr_gust ("Gust"): throws one foe back with a wall of wind (aimed at a foe)') && said.includes('- vindr_calm: stills the air over a place (worked on a place)'));
  assert.ok(said.includes('The one speaking to you now is your lord') && said.includes('- do "strike":') && said.includes('you do not ask for names') && said.includes('- do "power":') && said.includes('"with" is "sky"'));
  assert.ok(said.includes(`their name is ${SKY_NAME}`) && said.includes('"Sky" is no name') && !said.includes("no god's name"));
  // The tool can carry the steps, and one power is used once.
  const tool = calls.at(-1).tools.find((t) => t.name === 'npc_reply');
  assert.ok(['guard', 'strike', 'power'].every((s) => tool.input_schema.properties.then.items.properties.do.enum.includes(s)));
  assert.deepEqual(r.body.then.map((s) => [s.do, s.with, s.power || null]), [['guard', id('Solveig'), null], ['power', 'foes', 'vindr_gust'], ['strike', id('Ketil'), null]]);
  assert.ok(Number.isInteger(r.body.errandId));
  // It is kept as an errand in keys, and they know in the next line what they set out to do.
  const db = await mf.getD1Database('DB');
  const errand = await db.prepare('SELECT steps, asker FROM errands WHERE id = ?').bind(r.body.errandId).first();
  assert.deepEqual(JSON.parse(errand.steps).map((s) => [s.do, s.with, s.power || null]), [['guard', id('Solveig'), null], ['power', 'foes', 'vindr_gust'], ['strike', id('Ketil'), null]]);
  const turn = await db.prepare("SELECT text FROM turns WHERE session_id = ? AND npc_id = ? AND role = 'npc' ORDER BY id DESC LIMIT 1").bind(SKY.sessionId, id('Bjarni')).first();
  assert.ok(turn.text.includes('I set out to watch over Solveig, then use my power (vindr gust) on their foes, then strike Ketil down'), turn.text);
  await post('/npc/end-conversation', { ...SKY, npcId: id('Bjarni'), gameDay: 4, speaker: 'sky' });
});

test('one who is not their lord cannot have them strike, and a villager with nothing of their own takes no such step', async () => {
  answer = (name) => (name === 'npc_reply' ? { say: 'No.', action: 'none', regard: 'same', then: [step({ do: 'strike', with: id('Ketil') }), step({ do: 'power', power: 'vindr_gust', with: id('Ketil') }), step({ do: 'power', power: 'vindr_lift', with: id('Ketil') })] } : null);
  // (the same player in their mortal shape is not the god who raised them)
  let r = await talk(SKY, 'Bjarni', 'Strike Ketil down.', {}, { own: OWN });
  assert.deepEqual(r.body.then.map((s) => [s.do, s.with, s.power]), [['power', id('Ketil'), 'vindr_lift']]);
  assert.ok(!last().includes('The one speaking to you now is your lord') && last().includes('YOUR OWN POWERS'));
  await post('/npc/end-conversation', { ...SKY, npcId: id('Bjarni'), gameDay: 4 });
  r = await talk(SKY, 'Solveig', 'Strike Ketil down.', { speaker: 'sky' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.then, []);
  assert.ok(!last().includes('YOUR OWN POWERS') && !last().includes('WHAT YOU ARE NOW'));
  await post('/npc/end-conversation', { ...SKY, npcId: id('Solveig'), gameDay: 4, speaker: 'sky' });
});

test('a thought knows what they are and the order they are under, and the sky god is no lord in another world', async () => {
  answer = () => null;
  const think = (world, extra) => post('/npc/think', { ...world, npcId: id('Bjarni'), scene: { place: 'gimle_council_room', places: ['the_well'], people: [], gameDay: 4, hour: 12, near: true, ...extra } });
  let r = await think(SKY, { own: { ...OWN, order: { what: 'guard', on: id('Solveig') } } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(last().includes(`YOUR LORD'S ORDER. ${SKY_NAME} has told you to watch over Solveig and keep them from harm`), last().slice(-1500));
  assert.ok(last().includes('YOUR OWN POWERS') && !last().includes('STEPS OF YOUR OWN'));
  assert.equal((await think(SKY, { own: { powers: 'all' } })).status, 400);
  // (in another world the sky god is nobody's lord: it is as if no lord was named, and nothing is refused)
  assert.equal((await think(PLAIN, { own: OWN })).status, 200);
  assert.ok(!last().includes(SKY_NAME) && !last().includes('your lord') && last().includes('YOUR OWN POWERS'));
  assert.equal((await talk(PLAIN, 'Bjarni', 'Hello.', { speaker: 'thor' }, { own: OWN })).status, 200);
  assert.ok(!last().includes(SKY_NAME) && !last().includes('your lord'));
  await post('/npc/end-conversation', { ...PLAIN, npcId: id('Bjarni'), gameDay: 4, speaker: 'thor' });
  // A mortal champion is told so.
  r = await think(SKY, { own: { under: 'sky', as: 'champion', title: 'the champion', powers: [WIND[0]] } });
  assert.ok(last().includes('You are a mortal still') && last().includes(`It was ${SKY_NAME} who chose you`) && !last().includes('you are a god under them'), last().slice(-900));
  // Their lord bids two of the court try their powers before him.
  answer = (name) => (name === 'npc_reply' ? { say: 'Gladly, lord.', action: 'none', regard: 'same', then: [step({ do: 'contest', with: id('Ketil') })] } : null);
  r = await talk(SKY, 'Bjarni', 'Show me which of you is the stronger.', { speaker: 'sky' }, { own: { ...OWN, rivals: [id('Ketil')] } });
  assert.deepEqual(r.body.then.map((s) => [s.do, s.with]), [['contest', id('Ketil')]], JSON.stringify(r.body));
  assert.ok(last().includes('do "contest"') && last().includes(`${id('Ketil')} (Ketil)`));
  await post('/npc/end-conversation', { ...SKY, npcId: id('Bjarni'), gameDay: 4, speaker: 'sky' });
  answer = () => null;
  // Thor can stand as the one who raised somebody in an ordinary world.
  r = await talk(PLAIN, 'Bjarni', 'Hold the gate.', { speaker: 'thor' }, { own: { under: 'thor', title: 'a god of the gate' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(last().includes('It was Thor who raised you') && last().includes('The one speaking to you now is your lord'));
});

test('of their own will they come to their lord, use a power or go at a foe, when the game says that they can', async () => {
  const WILL = { ...OWN, foes: 1, will: ['seek_lord', 'power', 'strike', 'sing_opera'] };
  assert.deepEqual(readOwn({ own: WILL }, 'sky').will, ['seek_lord', 'power', 'strike']);
  assert.deepEqual(readOwn({ own: { ...WILL, free: [] } }, 'sky').will, ['seek_lord', 'strike']);
  assert.deepEqual(readOwn({ own: WILL }, '').will, ['power']); // (nobody's lord in this world: nobody to go to)
  assert.equal(readOwn({ own: { ...WILL, will: 'all' } }, 'sky'), null);
  assert.equal(readOwn({ own: { ...WILL, free: ['a b'] } }, 'sky'), null);

  const steps = [
    step({ do: 'seek_lord', with: 'sky', say: 'Lord, the goose spoke again, and it asked for you.' }),
    step({ do: 'power', power: 'vindr_gust', with: 'foes' }), step({ do: 'strike', with: 'foes' }),
  ];
  answer = (name) => (name === 'npc_think' ? { ...THOUGHT, steps, hail: '', gasp: '', if_i_bump: '', if_bumped: '' } : null);
  const think = (own, extra = {}, world = SKY) => post('/npc/think', { ...world, npcId: id('Bjarni'), scene: { place: 'the_well', places: ['the_well'], people: [], gameDay: 5, hour: 12, near: true, weather: 'clear', sights: [], own, ...extra } });
  let r = await think(WILL);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.steps.map((s) => [s.do, s.with, s.power || null]), [['seek_lord', 'sky', null], ['power', FOES, 'vindr_gust'], ['strike', FOES, null]]);
  assert.ok(last().includes('OF YOUR OWN WILL') && last().includes(`go to ${SKY_NAME}, wherever they are`), last().slice(-3000));
  const tellId = r.body.steps[0].tellId;
  assert.ok(Number.isInteger(tellId));

  // The words were said to him: they know it in the next thought, and no memory is written for the god himself.
  assert.equal((await post('/npc/told', { ...SKY, tellId, gameDay: 5 })).body.heard, true);
  const db = await mf.getD1Database('DB');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE session_id = ? AND npc_id = 'sky'").bind(SKY.sessionId).first()).n, 0);
  r = await think({ ...WILL, foes: 0, free: ['vindr_lift'] }, { people: ['sky'] });
  assert.ok(last().includes('the goose spoke again'), 'they know what they have told him');
  assert.ok(last().includes('your lord, is close by') && !last().includes('Nobody goes on as if nothing were there'), last().slice(-3000));
  assert.deepEqual(r.body.steps.map((s) => s.do), ['seek_lord'], 'no foe in sight: nobody to go at');

  // Nobody of the valley is struck of their own will, whoever they name, and a power is one of those that are free.
  steps.splice(0, 3, step({ do: 'strike', with: id('Ketil') }), step({ do: 'power', power: 'vindr_gust', with: id('Ketil') }), step({ do: 'power', power: 'vindr_lift', with: id('Ketil') }));
  r = await think(WILL);
  assert.deepEqual(r.body.steps.map((s) => [s.do, s.with, s.power]), [['power', id('Ketil'), 'vindr_lift']]);
  r = await think({ ...WILL, free: ['vindr_gust'] });
  assert.deepEqual(r.body.steps.map((s) => s.do), ['stroll']);
  // A contest with another god of the court, when one is free for it.
  steps.splice(0, 3, step({ do: 'contest', with: id('Ketil'), say: 'Ketil! Your sun against my wind. Let our lord judge.' }));
  const TRIAL = { ...WILL, will: ['contest'], rivals: [id('Ketil')] };
  assert.deepEqual(readOwn({ own: { ...TRIAL, rivals: [] } }, 'sky').will, []);
  assert.equal(readOwn({ own: { ...TRIAL, rivals: ['a b'] } }, 'sky'), null);
  r = await think(TRIAL);
  assert.deepEqual(r.body.steps.map((s) => [s.do, s.with]), [['contest', id('Ketil')]]);
  assert.ok(last().includes('do "contest"') && last().includes(`${id('Ketil')} (Ketil)`), last().slice(-2500));
  r = await think({ ...TRIAL, rivals: [id('Solveig')] });
  assert.deepEqual(r.body.steps.map((s) => s.do), ['stroll'], 'only one who is free for it');
  // A game that says nothing of a will gets none, and a villager with nothing of their own neither.
  r = await think(OWN);
  assert.ok(!last().includes('OF YOUR OWN WILL'));
  assert.deepEqual(r.body.steps.map((s) => s.do), ['stroll']);
  r = await think(undefined, {}, PLAIN);
  assert.deepEqual(r.body.steps.map((s) => s.do), ['stroll']);
});

test('with foes in sight the last thing a god of the court is told is to go at them', () => {
  const own = (more) => ({ under: 'sky', as: 'god', title: 'the Wind of Heaven', order: null, free: null, rivals: [], foes: 2, will: ['seek_lord', 'power', 'strike'],
    powers: [{ id: 'gust', name: '', does: 'throws them back', on: 'foe' }, { id: 'calm', name: '', does: 'calms somebody', on: 'living' }], ...more });
  const said = foesNowLines(own({}));
  assert.ok(said.length === 1 && said[0].includes('"strike" or "power" (gust)') && !said[0].includes('calm'));
  assert.ok(foesNowLines(own({ free: ['calm'] }))[0].includes('first step is "strike", with'));
  for (const more of [{ foes: 0 }, { foes: null }, { will: ['seek_lord'] }, { will: ['power'], free: ['calm'] }]) assert.deepEqual(foesNowLines(own(more)), [], JSON.stringify(more));
});

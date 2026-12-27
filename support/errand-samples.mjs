// Asks a running backend for three errands for the story screen, from three villagers of a made-up save, and prints them:
// for reading real errands, and for trying one model against another on the same asks.
//
//   GAME_SECRET=... node support/errand-samples.mjs <base url of the backend> [name of the run]
//
// It makes its own save (s_errandsample_<run>, player "errandsample_<run>") and touches no other. The secret is read from the
// environment and never printed. Run it against a local `wrangler dev` to try a model without changing anything live:
//   npx wrangler dev --var ERRAND_MODEL:<model id>
import { writeFileSync } from 'node:fs';

const [base, run = 'run'] = process.argv.slice(2);
const secret = process.env.GAME_SECRET;
if (!base || !secret) { console.error('usage: GAME_SECRET=... node support/errand-samples.mjs <base url> [name of the run]'); process.exit(2); }

// (a save of its own for each run, so that two runs start from the same)
const tag = run.replace(/[^A-Za-z0-9]/g, '').slice(0, 20) || 'run';
const me = { sessionId: `s_errandsample_${tag}`, playerId: `errandsample_${tag}` };
const post = async (path, body) => {
  const started = Date.now();
  const r = await fetch(base.replace(/\/$/, '') + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-game-secret': secret }, body: JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch { /* no JSON: the status says enough */ }
  return { status: r.status, ms: Date.now() - started, data };
};

const FOLK = {
  Sigrid: { trade: 'farm wife', role: 'farmer', temper: 'proud and stubborn', faith: 'Thor and Frey',
    about: 'She runs the farm alone since her husband rowed out and did not come back. She does not take help twice.',
    family: 'Leif the shepherd is your son.', grudges: 'Frode owes you barley and talks instead of paying.' },
  Hallvard: { trade: "jarl's steward", role: 'warrior', temper: 'proud and stubborn', faith: 'Odin and Thor',
    about: "He keeps the jarl's house, its stores and its keys. He counts everything twice, and lets people know what the number was.",
    family: 'Ingrid the dyer is your sister.', grudges: 'Somebody has been at the stores, and the tally does not come out.' },
  Gudrun: { trade: 'weaver', role: 'weaver', temper: 'gossipy and curious', faith: 'Freyja first, and Frigg at the loom',
    about: 'Her loom stands by the door, so that she sees who goes past. She has buried two husbands and speaks well of one.',
    family: 'Signe the net maker is your daughter.', grudges: 'Ingeborg the brewer spreads half of what she hears and makes up the rest.' },
  Frode: { trade: 'farmer', role: 'farmer', temper: 'easy and talkative', faith: 'Frey', about: 'He farms the low fields and is late with everything.', family: '', grudges: '' },
  Ingeborg: { trade: 'brewer', role: 'brewer', temper: 'sharp-tongued', faith: 'Thor', about: 'She brews by the west gate and hears everything.', family: '', grudges: '' },
  Ulf: { trade: 'hunter', role: 'hunter', temper: 'quiet and watchful', faith: 'Ull and Odin', about: 'He is in the hills more than in the village.', family: '', grudges: '' },
};
const PLACES = [
  ['the_well', 'the well in the middle of the village'], ['the_cart', 'the cart on the square'], ['the_barrels', 'the barrels on the square'],
  ['the_stores', 'the stores on the square'], ['the_square', 'the village square'], ['the_longhouse', "outside the jarl's hall"],
  ['the_north_gate', 'the north gate of the village'], ['the_west_gate', 'the west gate of the village'], ['the_smithy', 'the smithy'],
  ['the_brewhouse', 'the brewhouse by the west gate'], ['churchyard', 'the yard of the small church'], ['graveyard', 'the old graveyard'],
  ['home_door', "outside the smith's house, where the player lives"], ['mountain_road', 'where the mountain road leaves the village to the north'],
  ['pyre', 'the river bank south of the village, where the dead are burned'], ['site:Barrow', 'the old barrow, a grave mound'],
  ['site:HermitCave', "the hermit's cave in the hills"], ['site:Watchtower', 'the old watchtower'],
].map(([id, what]) => ({ id, what }));
const menuFor = (name) => ({
  from: { name, trade: FOLK[name].trade, role: FOLK[name].role, temper: FOLK[name].temper, faith: FOLK[name].faith },
  player: { mortal: true, day: 2, time: 'day' },
  people: Object.keys(FOLK).filter((n) => n !== name).map((n) => ({ name: n, trade: FOLK[n].trade })),
  places: PLACES,
  standings: [{ id: 'village', name: 'The village', text: 'They know your face and not much more.' }, { id: 'jarl', name: 'The jarl', text: 'He has not heard of you.' }],
  deeds: [], news: ['after_dark', 'fell_out', 'found', 'good_turn'],
  behind: ['You came home to the smithy and found it cold.'], before: [],
});

const out = { run, base: new URL(base).hostname.startsWith('127.') || new URL(base).hostname === 'localhost' ? 'local' : 'live', errands: [] };
for (const [name, f] of Object.entries(FOLK)) {
  const core = { job: f.trade, role: f.role, personality: f.temper, faith: f.faith, about: f.about };
  if (f.family) core.family = f.family;
  if (f.grudges) core.grudges = f.grudges;
  const r = await post('/npc/register', { ...me, npcId: `villager_${name}`, name, kind: 'mortal', core });
  if (r.status !== 200) { console.error('could not make', name, 'known:', r.status, JSON.stringify(r.data)); process.exit(1); }
}
// Something behind two of them, so that an errand can lean on it: the newcomer helped Sigrid once, and was rude to Hallvard.
await post('/npc/event', { ...me, npcId: 'villager_Sigrid', eventType: 'helped_by', about: me.playerId, importance: 7, gameDay: 1 });
await post('/npc/event', { ...me, npcId: 'villager_Hallvard', eventType: 'insulted_by', about: me.playerId, importance: 6, gameDay: 1 });

for (const name of ['Sigrid', 'Hallvard', 'Gudrun']) {
  const r = await post('/story/errand', { ...me, npcId: `villager_${name}`, gameDay: 2, menu: menuFor(name) });
  const d = r.data || {};
  out.errands.push({ from: name, status: r.status, seconds: Math.round(r.ms / 100) / 10, wroteWith: d.wroteWith, microUsd: d.microUsd, error: d.error, why: d.why, errand: d.errand });
  console.log(`${name}: ${r.status} in ${Math.round(r.ms / 100) / 10} s${d.errand ? `, "${d.errand.title}"` : ''}`);
}
const file = `errand-samples-${tag}.json`;
writeFileSync(file, JSON.stringify(out, null, 1));
console.log('written to', file);

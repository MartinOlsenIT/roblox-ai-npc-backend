// What a thought and a talk line cost the database, in a world that has been lived in for a long time.
// The free plan allows 5,000,000 rows read a day; on 28 Dec 2026 they were used up, because every thought
// read every memory of the whole world twice. The real Worker, a real local database, a fake Claude.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { workerModules } from '../support/worker-modules.js';

const GAME_SECRET = 'test-game-secret';
const USAGE = { input_tokens: 700, cache_read_input_tokens: 3000, output_tokens: 200 };
const STEP = { do: 'work', at: 'boathouse', with: 'nobody', say: '', reply: '', about: 'nobody' };
const ANSWER = {
  npc_think: { thought: 'The nets are torn.', mood: 'calm', steps: [STEP], pray_to: 'nobody', pray_for: 'nothing', prayer: '', hail: '', gasp: '', if_i_bump: '', if_bumped: '' },
  npc_act: { say: 'Aye.', action: 'none', target: 'nobody' },
};
const VILLAGERS = 40;
const DAYS = 40;       // game days the world has been lived in
const TODAY = 50;
const PRAYERS = 30;    // prayers each villager has made

let mf;
let db;
let asked = '';       // what the AI was last asked

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: workerModules,
    compatibilityDate: '2026-01-01',
    d1Databases: { DB: 'cost' },
    bindings: { GAME_SECRET, ADMIN_TOKEN: 'a', ANTHROPIC_API_KEY: 'sk-test', COOLDOWN_MS: '0', THINK_COOLDOWN_MS: '0', CONTENT_RATING: 'restricted', KEEP_CHAT_MEMORY: 'true', D1_METER: 'true', DB_USE_SAMPLE: '1' },
    outboundService: async (request) => {
      const body = await request.json();
      if (body.tool_choice.name === 'npc_think') asked = JSON.stringify(body.messages);
      return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: body.tool_choice.name, input: ANSWER[body.tool_choice.name] }], usage: USAGE });
    },
  }));
  db = await mf.getD1Database('DB');
  const sql = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8')
    .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  for (const s of sql) await db.prepare(s).run();
});
after(async () => { await mf.dispose(); });

const me = { sessionId: 's_4242', playerId: '4242' };
const post = async (path, body) => {
  const r = await mf.dispatchFetch('http://backend.test' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-game-secret': GAME_SECRET }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json(), read: Number(r.headers.get('x-d1-rows-read')), written: Number(r.headers.get('x-d1-rows-written')) };
};
const think = (name, scene = {}) => post('/npc/think', {
  ...me, npcId: `villager_${name}`,
  scene: { place: 'well', places: ['well', 'boathouse', 'home'], people: ['villager_V1'], gameDay: TODAY, hour: 12, near: true, eyes: true, ...scene },
});

// Forty villagers who have each seen six things a day for forty days, most of it done by Thor or by the newcomer,
// a month of costs in the diary, and the beliefs, prayers and news that go with a month.
async function liveIn() {
  for (let v = 0; v < VILLAGERS; v += 1) {
    await post('/npc/register', { ...me, npcId: `villager_V${v}`, name: `V${v}`, kind: 'mortal', core: { job: 'herder', personality: 'quiet' } });
  }
  const stamp = Date.now() - 3600_000;
  let batch = [];
  const flush = async () => { if (batch.length) await db.batch(batch); batch = []; };
  const moods = ['afraid', 'angry', 'grateful', 'curious', 'happy'];
  for (let v = 0; v < VILLAGERS; v += 1) {
    for (let day = TODAY - DAYS; day < TODAY; day += 1) {
      for (let i = 0; i < 6; i += 1) {
        const about = i % 3 === 0 ? '4242' : i % 3 === 1 ? 'thor' : `villager_V${(v + i) % VILLAGERS}`;
        batch.push(db.prepare(
          `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
           VALUES (?, ?, 'game', ?, 'saw_deed', ?, ?, ?, ?, ?)`,
        ).bind(me.sessionId, `villager_V${v}`, about, moods[(v + day + i) % moods.length], 4 + ((v + i) % 6), `I saw it myself: thing ${day}.${i}.`, day, stamp));
        if (batch.length >= 90) await flush();
      }
    }
    for (const about of ['4242', 'thor', 'self', 'village']) {
      batch.push(db.prepare('INSERT INTO beliefs (session_id, npc_id, about, belief, mood, game_day, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(me.sessionId, `villager_V${v}`, about, 'They are not like us.', moods[v % moods.length], TODAY - 1, stamp));
    }
  }
  // Thirty prayers each: most met with silence, one a god answered, one that still waits.
  for (let v = 0; v < VILLAGERS; v += 1) {
    for (let i = 0; i < PRAYERS; i += 1) {
      const answer = i === PRAYERS - 1 ? null : i === PRAYERS - 2 ? 'granted' : 'silence';
      batch.push(db.prepare('INSERT INTO prayers (session_id, npc_id, god, kind, words, game_day, created_at, answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(me.sessionId, `villager_V${v}`, i % 2 ? 'thor' : 'odin', 'protection', 'Keep the storm from us.', TODAY - 1, stamp, answer));
      if (batch.length >= 90) await flush();
    }
  }
  await flush();
  // (as schema.sql does once for the prayers made before the counts were kept)
  await db.prepare(
    `INSERT OR IGNORE INTO prayer_counts (session_id, npc_id, god, prayed, heard, unheard)
     SELECT session_id, npc_id, god, COUNT(*), SUM(CASE WHEN answer IS NOT NULL AND answer != 'silence' THEN 1 ELSE 0 END),
            SUM(CASE WHEN answer = 'silence' THEN 1 ELSE 0 END) FROM prayers GROUP BY session_id, npc_id, god`,
  ).run();
  const month = new Date().toISOString().slice(0, 7);
  for (let d = 1; d <= 28; d += 1) {
    for (const purpose of ['talk', 'memory', 'think', 'night', 'book', 'telling', 'errand', 'gathering']) {
      batch.push(db.prepare('INSERT OR IGNORE INTO spend (day, purpose, calls, micro_usd) VALUES (?, ?, 10, 2000)').bind(`${month}-${String(d).padStart(2, '0')}`, purpose));
    }
  }
  await flush();
}

test('a thought, a talk line and the god\'s prayer list stay cheap in a world with thousands of memories', async () => {
  await liveIn();
  const total = (await db.prepare('SELECT COUNT(*) AS n FROM memories').first()).n;
  assert.equal(total, VILLAGERS * DAYS * 6);
  const costs = [];
  for (const name of ['V3', 'V4', 'V5', 'V6']) {
    const r = await think(name);
    assert.equal(r.status, 200);
    costs.push(r);
  }
  assert.match(asked, /stands in the village/);   // the village has a view of the newcomer, and the thought is told it
  const asGod = await think('V7', { people: ['thor'] });
  assert.equal(asGod.status, 200);
  const asGodAgain = await think('V10', { people: ['thor'] });
  const deed = await think('V8', { sights: [{ what: 'saw_deed', who: 'thor', deed: 'kill', whom: 'villager_V2', power: 'lightning' }] });
  assert.equal(deed.status, 200);
  const talk = await post('/npc/message', { ...me, npcId: 'villager_V9', message: 'Good day.', scene: { place: 'well', targets: ['player'], gameDay: TODAY } });
  assert.equal(talk.status, 200);
  const prayers = await post('/god/prayers', me);
  assert.equal(prayers.status, 200);
  assert.equal(prayers.body.prayers.length, 20);
  assert.equal(prayers.body.answered.length, 12);
  assert.deepEqual([prayers.body.prayers[0].prayed, prayers.body.prayers[0].heard, prayers.body.prayers[0].unheard], [PRAYERS / 2, 0, PRAYERS / 2 - 1]);
  const line = `rows read: thoughts ${costs.map((c) => c.read).join(', ')}; with a god ${asGod.read}, ${asGodAgain.read}; with a deed ${deed.read}; `
    + `talk line ${talk.read}; prayer list ${prayers.read}. rows written: thought ${costs[1].written}, deed ${deed.written}, talk ${talk.written}. memories in the world: ${total}`;
  console.log(line);
  // What is kept is read as one row. The first thought about somebody on a game day reckons the village's view of them:
  // that reads the memories anybody has of them these last ten days, and no more than that.
  const LIMIT = Number(process.env.COST_LIMIT || 500);
  const VIEW = VILLAGERS * 10 * 2 * 2 + 400;
  for (const c of [...costs.slice(1), asGodAgain, talk]) assert.ok(c.read <= LIMIT, line);
  for (const c of [costs[0], asGod]) assert.ok(c.read <= LIMIT + VIEW, line);
  assert.ok(deed.read <= LIMIT + 100, line);
  assert.ok(prayers.read <= 400, line);
  assert.ok(costs[1].written <= 12, line);
});

test('the kept view of the village is reckoned again when it has grown old, and only then', async () => {
  await think('V11');
  const before = /How the newcomer stands in the village: ([^.]+)\./.exec(asked)[1];
  // Everybody sees the newcomer do something terrible.
  const batch = [];
  for (let v = 0; v < VILLAGERS; v += 1) {
    for (const deed of ['burn the boathouse', 'kill a child', 'poison the well', 'cut down the holy tree', 'spit on the jarl']) {
      batch.push(db.prepare(
        `INSERT INTO memories (session_id, npc_id, source, about, event_type, mood, importance, note, game_day, created_at)
         VALUES (?, ?, 'game', '4242', 'saw_deed', 'angry', 10, ?, ?, ?)`,
      ).bind(me.sessionId, `villager_V${v}`, `I saw the newcomer ${deed}.`, TODAY, Date.now()));
    }
  }
  for (let i = 0; i < batch.length; i += 90) await db.batch(batch.slice(i, i + 90));
  const soon = await think('V12');
  assert.equal(/How the newcomer stands in the village: ([^.]+)\./.exec(asked)[1], before);   // the talk has not turned yet
  await db.prepare("UPDATE kept SET at = at - 61000 WHERE session_id = ? AND what = 'view:4242'").bind(me.sessionId).run();
  const later = await think('V13');
  assert.match(asked, /The village has turned against the newcomer/);
  assert.ok(soon.read < later.read, `${soon.read} ${later.read}`);
  const kept = JSON.parse((await db.prepare("SELECT value FROM kept WHERE session_id = ? AND what = 'view:4242'").bind(me.sessionId).first()).value);
  assert.equal(kept.day, TODAY);
  assert.ok(kept.wrong > 0);   // one the village hates may be called before the thing for a wrong done since the last one
});

test('the month\'s cost is summed once and then read as one row', async () => {
  const row = await db.prepare("SELECT value, at FROM kept WHERE session_id = '' AND what LIKE 'spend:%'").first();
  assert.ok(Number(row.value) >= 28 * 8 * 2000);
  await think('V14');
  assert.equal((await db.prepare("SELECT at FROM kept WHERE session_id = '' AND what LIKE 'spend:%'").first()).at, row.at);
});

test('what the requests cost is written down by day and kind, for the owner\'s page', async () => {
  const before = (await db.prepare("SELECT requests, rows_read, rows_written FROM db_use WHERE kind = 'think'").first()) || { requests: 0, rows_read: 0, rows_written: 0 };
  const r = await think('V15');
  let row = before;
  for (let i = 0; i < 40 && row.requests === before.requests; i += 1) {   // (it is written after the answer has left)
    await new Promise((done) => { setTimeout(done, 50); });
    row = await db.prepare("SELECT requests, rows_read, rows_written FROM db_use WHERE kind = 'think'").first();
  }
  assert.equal(row.requests, before.requests + 1);
  assert.ok(row.rows_read - before.rows_read >= r.read, `${row.rows_read - before.rows_read} ${r.read}`);
  assert.ok(row.rows_read - before.rows_read <= r.read + 600);   // (with the night's work, when there was one)
  assert.ok(row.rows_written - before.rows_written >= r.written + 1);
  const kinds = (await db.prepare('SELECT kind FROM db_use ORDER BY kind').all()).results.map((k) => k.kind);
  assert.deepEqual(kinds, ['other', 'prayers', 'talk', 'think']);
});

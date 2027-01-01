-- Database for the NPC backend (Cloudflare D1, which is SQLite).
-- Safe to run more than once.

-- One row per player session. A session is one player's whole world.
CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  player_id   TEXT NOT NULL,          -- Roblox user id, never a name
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  ended_at    INTEGER
);

-- One row per NPC in a session. "core" is the part that never fades.
CREATE TABLE IF NOT EXISTS npcs (
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL,          -- 'vampire' or 'mortal'
  core        TEXT NOT NULL,          -- JSON
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, npc_id)
);

-- Short-term memory: the current conversation, word for word.
-- Wiped when the conversation ends.
CREATE TABLE IF NOT EXISTS turns (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  role        TEXT NOT NULL,          -- 'player' or 'npc'
  text        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS turns_by_npc ON turns (session_id, npc_id, id);

-- Long-term memory: the filled-in form, never raw chat.
--   source 'game' = the game recorded it (a kill, a rescue). Kept.
--   source 'chat' = the AI summarised a conversation. Wiped when the
--                   session ends unless KEEP_CHAT_MEMORY is "true".
--   source 'gossip' = another villager told them. Wiped like 'chat'.
CREATE TABLE IF NOT EXISTS memories (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  source      TEXT NOT NULL,
  about       TEXT NOT NULL,
  event_type  TEXT NOT NULL,
  mood        TEXT,
  importance  INTEGER NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  game_day    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memories_by_npc ON memories (session_id, npc_id, importance);
-- What the village as a whole has seen of one person lately (repute.js), found without walking through every memory in the world.
CREATE INDEX IF NOT EXISTS memories_by_about ON memories (session_id, about, game_day);
-- One villager's memories of one kind (rumours, talks, what the game showed them) on one day, found without reading all they remember.
CREATE INDEX IF NOT EXISTS memories_by_source ON memories (session_id, npc_id, source, game_day);

-- Counters for the rate limits. key is 'p:<playerId>' or 'global'.
CREATE TABLE IF NOT EXISTS rate_limits (
  key      TEXT PRIMARY KEY,
  last_at  INTEGER NOT NULL,
  day      TEXT NOT NULL,
  count    INTEGER NOT NULL
);

-- Things worth a look on the dashboard.
CREATE TABLE IF NOT EXISTS security_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT '',
  session_id  TEXT,
  player_id   TEXT
);
CREATE INDEX IF NOT EXISTS security_by_time ON security_log (at);

-- What each villager feels and thinks right now (the last thought only).
CREATE TABLE IF NOT EXISTS minds (
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  mood        TEXT NOT NULL,
  thought     TEXT NOT NULL,
  game_day    INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, npc_id)
);

-- Gossip on its way. A villager has decided to tell somebody something, but the
-- listener only knows it once the game says the words were spoken. If the
-- speaker is stopped before that, nobody hears it. Told ones are kept for a while,
-- so that the speaker does not tell the same person the same news again.
CREATE TABLE IF NOT EXISTS tellings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  speaker     TEXT NOT NULL,
  listener    TEXT NOT NULL,
  about       TEXT NOT NULL,
  note        TEXT NOT NULL,           -- what the listener will remember
  say         TEXT NOT NULL,           -- the words themselves
  reply       TEXT NOT NULL DEFAULT '',
  importance  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  told_on     INTEGER                  -- the game day it was spoken, empty until then
);
CREATE INDEX IF NOT EXISTS tellings_by_speaker ON tellings (session_id, speaker);

-- Prayers. "answer" is empty until a god answers or the silence has lasted a day.
CREATE TABLE IF NOT EXISTS prayers (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id   TEXT NOT NULL,
  npc_id       TEXT NOT NULL,
  god          TEXT NOT NULL,
  kind         TEXT NOT NULL,
  words        TEXT NOT NULL,
  game_day     INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  answer       TEXT
);
CREATE INDEX IF NOT EXISTS prayers_by_npc ON prayers (session_id, npc_id, id);
-- The prayers that wait (the god's list, /god/prayers), and the ones a god has answered (that list, and a villager's first
-- thought after an answer), each found without reading the many that met silence.
CREATE INDEX IF NOT EXISTS prayers_open ON prayers (session_id, id) WHERE answer IS NULL;
CREATE INDEX IF NOT EXISTS prayers_heard ON prayers (session_id, npc_id, id) WHERE answer IS NOT NULL AND answer != 'silence';

-- How one villager's prayers to one god have fared, counted as they are made and answered,
-- so that the god's list does not count every prayer of the world each time it is opened.
CREATE TABLE IF NOT EXISTS prayer_counts (
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  god         TEXT NOT NULL,
  prayed      INTEGER NOT NULL,
  heard       INTEGER NOT NULL,        -- a god answered, whatever the answer
  unheard     INTEGER NOT NULL,        -- nobody answered in time
  PRIMARY KEY (session_id, npc_id, god)
);

-- What a villager thought first after a god answered their prayer, so that the god can see what came of it.
-- A thought is the AI's own text: these rows go when the session ends, as the thoughts do.
CREATE TABLE IF NOT EXISTS prayer_echoes (
  prayer_id   INTEGER PRIMARY KEY,
  session_id  TEXT NOT NULL,
  mood        TEXT NOT NULL,
  thought     TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS prayer_echoes_by_session ON prayer_echoes (session_id);

-- How much a villager trusts each god, 0 to 10. No row means 5, like most people.
CREATE TABLE IF NOT EXISTS faith (
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  god         TEXT NOT NULL,
  level       INTEGER NOT NULL,
  PRIMARY KEY (session_id, npc_id, god)
);

-- Who the character is talking to right now, so that a talk with a god and a
-- talk with the player never run together.
CREATE TABLE IF NOT EXISTS talks (
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  speaker     TEXT NOT NULL,
  PRIMARY KEY (session_id, npc_id)
);

-- What Claude has really cost, per day, in millionths of a dollar.
CREATE TABLE IF NOT EXISTS spend (
  day        TEXT NOT NULL,
  purpose    TEXT NOT NULL,           -- 'talk', 'memory', 'think', 'night', 'page', 'telling' or 'errand'
  calls      INTEGER NOT NULL,
  micro_usd  INTEGER NOT NULL,
  PRIMARY KEY (day, purpose)
);

-- What has happened in the world that people talk about: a god seen, a body
-- found, an uproar, a far-off king dead. Written by the GAME from its own fixed
-- sentences, never from what a player typed or an AI wrote, so it is kept
-- between sessions. Every villager knows the newest and heaviest of it.
CREATE TABLE IF NOT EXISTS happenings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  kind        TEXT NOT NULL,
  title       TEXT NOT NULL,           -- the headline in the game's history tab
  text        TEXT NOT NULL,           -- what the villagers have heard
  place       TEXT NOT NULL DEFAULT '',
  weight      INTEGER NOT NULL,        -- 1 to 10
  far         INTEGER NOT NULL DEFAULT 0, -- 1 = word from far away
  game_day    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS happenings_by_world ON happenings (session_id, id);

-- How far the story has come in this world. One row per checkpoint, written the
-- first time it is reached. "knows" is what that changes for the villagers.
CREATE TABLE IF NOT EXISTS story (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  checkpoint  TEXT NOT NULL,
  title       TEXT NOT NULL,
  knows       TEXT NOT NULL DEFAULT '',
  game_day    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE (session_id, checkpoint)
);

-- The named places of a world, as the game last told them with a thought. A talk
-- needs them too, so that a villager who is asked the way points to a real place.
CREATE TABLE IF NOT EXISTS places (
  session_id  TEXT PRIMARY KEY,
  list        TEXT NOT NULL,           -- JSON, a list of place ids
  updated_at  INTEGER NOT NULL
);

-- Villagers who are dead and buried. The others still know their names, and
-- know that they are gone. A new register of the same id takes the mark away
-- (the game gives a name to somebody new when the grave marker has weathered).
CREATE TABLE IF NOT EXISTS gone (
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  game_day    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, npc_id)
);

-- What a villager has come to hold true about somebody (or "self", or "village")
-- after sleeping on it. One for each, the newest replaces the old. Written by an
-- AI from the villager's own memories, so it goes when the chat memories go.
CREATE TABLE IF NOT EXISTS beliefs (
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  about       TEXT NOT NULL,
  belief      TEXT NOT NULL,
  mood        TEXT,
  game_day    INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, npc_id, about)
);

-- The last night each villager slept on: the game day of the morning after, and
-- the newest memory that was turned over then.
CREATE TABLE IF NOT EXISTS nights (
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  game_day    INTEGER NOT NULL,
  memory_id   INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, npc_id)
);

-- When the village comes together: a burial, a feast, the thing. Called by the
-- backend when there is cause, held by the game, and for the thing closed with
-- a verdict reckoned from what those who stood there remember.
CREATE TABLE IF NOT EXISTS gatherings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  kind        TEXT NOT NULL,           -- 'burial', 'feast' or 'thing'
  about       TEXT NOT NULL,           -- whom it is held for, or over
  game_day    INTEGER NOT NULL,
  state       TEXT NOT NULL,           -- 'called' or 'over'
  verdict     TEXT NOT NULL DEFAULT '',
  present     INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS gatherings_by_world ON gatherings (session_id, id);

-- The world's book: the pages its keepers write (a skald's verse, a chronicler's
-- entry, a seer's foretelling), one a game day each at most. Written only from
-- the game's own sentences and deeds, never from a talk, so they are kept
-- between sessions. A row with an empty text is a page that was begun and not
-- finished; it is never shown.
CREATE TABLE IF NOT EXISTS pages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,           -- who wrote it
  keeper      TEXT NOT NULL,           -- 'skald', 'chronicler' or 'seer'
  part        TEXT NOT NULL,           -- 'present' or 'future'
  title       TEXT NOT NULL,
  text        TEXT NOT NULL,
  game_day    INTEGER NOT NULL,
  upto        INTEGER NOT NULL DEFAULT 0, -- the newest happening it was written from
  story_upto  INTEGER NOT NULL DEFAULT 0, -- the newest story checkpoint it was written from
  created_at  INTEGER NOT NULL,
  UNIQUE (session_id, npc_id, game_day)
);
CREATE INDEX IF NOT EXISTS pages_by_world ON pages (session_id, id);

-- The telling at the end (telling.js): the player's whole saga in three parts,
-- told by the skald when the player ends the world's story. One a game day; a
-- row with an empty title is a telling begun and not finished, never shown.
-- Written from the game's own sentences, the world's happenings and the
-- keepers' pages only, so it is kept when the session ends.
CREATE TABLE IF NOT EXISTS sagas (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL DEFAULT '', -- the skald who told it, if the world has one
  teller      TEXT NOT NULL DEFAULT '', -- their name
  title       TEXT NOT NULL DEFAULT '',
  origin      TEXT NOT NULL DEFAULT '',
  days        TEXT NOT NULL DEFAULT '',
  ending      TEXT NOT NULL DEFAULT '',
  game_day    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE (session_id, game_day)
);

-- What a villager said in a talk that they would do, kept until the game says how it went (errands.js).
-- "steps" holds keys only (what, where, with whom), never anything that was said.
CREATE TABLE IF NOT EXISTS errands (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  asker       TEXT NOT NULL,           -- the one spoken with: the player's id, or a god, or an old man from the road
  steps       TEXT NOT NULL,           -- JSON
  state       TEXT NOT NULL,           -- open, done, broken, stood_up, dropped
  game_day    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS errands_by_npc ON errands (session_id, npc_id, id);

-- How far one villager trusts the one they have talked with (the newcomer, or an old man from the road): 0 to 10, 5 is how one
-- meets a stranger. Moved a step at a time by how a line of a talk left them (errands.js), at most two steps a game day.
-- A number only: nothing anybody wrote. Trust in a god is in faith.
CREATE TABLE IF NOT EXISTS regards (
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  about       TEXT NOT NULL,
  level       INTEGER NOT NULL,
  game_day    INTEGER NOT NULL,        -- the day it last moved
  moved       INTEGER NOT NULL,        -- how far it has moved that day (-2 to 2)
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, npc_id, about)
);

-- Errands for the story screen that a villager made up (story-errands.js): the name and opening words the AI wrote, the
-- kinds of its steps, which model wrote it, what it cost, and whether the game took it. The errand itself is in the
-- game's own save. AI text written from memories of talks: deleted when the session ends, unless KEEP_CHAT_MEMORY.
CREATE TABLE IF NOT EXISTS story_errands (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  game_day    INTEGER NOT NULL,
  title       TEXT NOT NULL,
  blurb       TEXT NOT NULL,
  shape       TEXT NOT NULL,           -- the kinds of the steps in order: "go,talk,choice"
  model       TEXT NOT NULL,
  state       TEXT NOT NULL,           -- written, taken, turned_down
  why         TEXT NOT NULL DEFAULT '', -- the game's reason when it turned the errand down
  micro_usd   INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS story_errands_by_session ON story_errands (session_id, id);

-- Who has a part in an errand the AI wrote, kept beside it until the game says how it ended. Then each of them gets a
-- memory of their part. parts is JSON: the options' words and each villager's first line in the steps and in each option.
-- AI text: deleted when the session ends, unless KEEP_CHAT_MEMORY.
CREATE TABLE IF NOT EXISTS story_errand_ends (
  errand_id   INTEGER PRIMARY KEY,
  session_id  TEXT NOT NULL,
  parts       TEXT NOT NULL,           -- JSON
  state       TEXT NOT NULL,           -- open, ended
  option      INTEGER,                 -- which option the player chose, from 1, or null with no choice
  ended_at    INTEGER
);
CREATE INDEX IF NOT EXISTS story_errand_ends_by_session ON story_errand_ends (session_id);

-- Reckonings that cost a walk through many rows and change slowly: what the whole village makes of one from outside
-- (what = 'view:<who>'), and what the month has cost (session_id '', what = 'spend:<month>'). Reckoned at most once
-- in KEPT_SECONDS and kept here, so that a thought reads one row instead of adding everything up again.
-- Numbers and keys only, never text.
CREATE TABLE IF NOT EXISTS kept (
  session_id  TEXT NOT NULL,
  what        TEXT NOT NULL,
  value       TEXT NOT NULL,           -- JSON
  at          INTEGER NOT NULL,
  PRIMARY KEY (session_id, what)
);

-- What the game's requests have cost the database, by day and kind of request ('think', 'talk', 'prayers', 'other'),
-- as D1 counts it: rows read and rows written, which the plan's limits and prices are on. One request in ten is
-- written down and counted for ten, so the sums are estimates. For the owner's page. Numbers only.
CREATE TABLE IF NOT EXISTS db_use (
  day           TEXT NOT NULL,
  kind          TEXT NOT NULL,
  requests      INTEGER NOT NULL,
  rows_read     INTEGER NOT NULL,
  rows_written  INTEGER NOT NULL,
  PRIMARY KEY (day, kind)
);

-- What the village has built and who was born in it (village.js): the game's own count, sent when it changes, one row
-- for each part of it ('works', 'kin', 'grown'). The game's short words, and names and natures an AI made for a child
-- out of the game's own facts. Nothing a player said. For the owner's page.
CREATE TABLE IF NOT EXISTS village (
  session_id  TEXT NOT NULL,
  part        TEXT NOT NULL,
  game_day    INTEGER NOT NULL,
  state       TEXT NOT NULL,           -- JSON
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, part)
);

-- The prayers made before prayer_counts was there. A pair that is already counted is left alone.
INSERT OR IGNORE INTO prayer_counts (session_id, npc_id, god, prayed, heard, unheard)
  SELECT session_id, npc_id, god, COUNT(*),
         SUM(CASE WHEN answer IS NOT NULL AND answer != 'silence' THEN 1 ELSE 0 END),
         SUM(CASE WHEN answer = 'silence' THEN 1 ELSE 0 END)
  FROM prayers GROUP BY session_id, npc_id, god;

-- How each one who is dead died (deaths.js): keys and counts only, written once by the
-- game's report of the death. Their own memories and thoughts are deleted with it,
-- what others remember of them stays. forgot: how many memories went with them.
-- mourners: how many were given a memory of the death. heirs: childer who kept
-- something of a sire. A new register of the same id takes the row away, like the
-- mark in gone.
CREATE TABLE IF NOT EXISTS deaths (
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  game_day    INTEGER NOT NULL,
  how         TEXT NOT NULL,
  killer      TEXT NOT NULL DEFAULT '',
  thing       TEXT NOT NULL DEFAULT '',
  age         INTEGER,
  kind        TEXT NOT NULL DEFAULT 'mortal',
  forgot      INTEGER NOT NULL DEFAULT 0,
  mourners    INTEGER NOT NULL DEFAULT 0,
  heirs       INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, npc_id)
);

-- The night walker's case (case.js): the player, a mortal, named a villager
-- before the thing as the one who drinks blood at night. The game judges; this
-- is what was said, how it went, and what was done with the one who was judged.
-- truth: 1 when it really was them (the game's word; no villager is told it
-- unless it showed before all eyes).
CREATE TABLE IF NOT EXISTS accusations (
  session_id    TEXT NOT NULL,
  gathering_id  INTEGER NOT NULL,
  accused       TEXT NOT NULL,
  accuser       TEXT NOT NULL,
  proofs        TEXT NOT NULL,             -- JSON list, the game's own sentences
  verdict       TEXT NOT NULL DEFAULT '',  -- as in gatherings
  truth         INTEGER NOT NULL DEFAULT 0,
  ending        TEXT NOT NULL DEFAULT '',  -- 'staked', 'banished' or 'spared'
  against       INTEGER NOT NULL DEFAULT 0,
  stood_for     INTEGER NOT NULL DEFAULT 0,
  game_day      INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (session_id, gathering_id)
);

-- The skald's telling by the fire (evening.js), one a game day at most. Made only from the game's own sentences and deeds
-- that villagers saw, never from a talk, so it is kept between sessions like the book's pages. A row with an empty title was
-- begun and not finished. heard: how many villagers heard it to the end (0: it was not held).
CREATE TABLE IF NOT EXISTS evenings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id   TEXT NOT NULL,
  game_day     INTEGER NOT NULL,
  npc_id       TEXT NOT NULL,             -- who told it
  form         TEXT NOT NULL DEFAULT '',  -- 'deed', 'riddle' or 'old_tale'
  title        TEXT NOT NULL DEFAULT '',
  lines        TEXT NOT NULL DEFAULT '[]',
  calls        TEXT NOT NULL DEFAULT '[]', -- what listeners called out: [{ who, after, say }]
  about        TEXT NOT NULL DEFAULT '',
  upto         INTEGER NOT NULL DEFAULT 0, -- the newest happening, checkpoint and memory it could know of
  story_upto   INTEGER NOT NULL DEFAULT 0,
  memory_upto  INTEGER NOT NULL DEFAULT 0,
  heard        INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  UNIQUE (session_id, game_day)
);

-- The stones with runes over the dead (evening.js), one for each, raised when nobody can call them back any more. line: who
-- raised it after whom, the backend's own words; words: what an AI cut after it, out of the game's own facts.
CREATE TABLE IF NOT EXISTS stones (
  session_id  TEXT NOT NULL,
  npc_id      TEXT NOT NULL,
  name        TEXT NOT NULL,
  raisers     TEXT NOT NULL DEFAULT '',   -- ids, by commas
  line        TEXT NOT NULL DEFAULT '',
  words       TEXT NOT NULL DEFAULT '',
  game_day    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, npc_id)
);

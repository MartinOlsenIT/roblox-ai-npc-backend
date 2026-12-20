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

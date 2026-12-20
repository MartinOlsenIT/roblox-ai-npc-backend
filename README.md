# NPC backend

The server that sits between your Roblox game and Claude.

```
Roblox server  --->  this backend  --->  Claude
                         |
                         v
                  database (NPC cores, memories, security log)
```

Roblox never holds the Claude key. It only knows the backend address and one
shared secret.

## What is in here

| File | What it is |
|---|---|
| `src/index.js` | The backend: endpoints, database, the Claude call |
| `src/lib.js` | The rules: validation, rate limits, what the AI may return, the memory form |
| `schema.sql` | The database tables |
| `wrangler.jsonc` | Cloudflare settings |
| `test/` | 112 automated tests. Run them with `npm test` |
| `roblox/NpcBrain.luau` | Example Roblox server script that calls the backend (not tested yet) |

## What has been tested, and what has not

Tested (automated, passing):

- All the rules in `src/lib.js`.
- Every endpoint, running in Cloudflare's real local runtime with a real local
  database. Claude is replaced by a fake in these tests.
- The real `wrangler dev` server starts and serves every endpoint.

Not tested yet:

- **A real answer from Claude.** No API key was available. A request with a
  fake key reached Claude's API and was rejected for the key, as expected, so
  the address and headers are right. Whether Claude accepts the request body
  (the strict tool, the forced tool choice, the model name) is unconfirmed
  until you run it once with a real key.
- **The Roblox script.** Written from Roblox's docs, never run or type-checked.
- **Deploying to Cloudflare.** That needs your account.

## Setup

You need Node.js 22 or newer and a free Cloudflare account.

```
npm install
npm test
```

All 112 tests should pass.

### Try it on your own PC first

```
copy .dev.vars.example .dev.vars
```

Open `.dev.vars` and put in your real Claude API key and two long random
strings for the secrets. Then:

```
npm run db:local
npm run dev
```

The backend is now on `http://localhost:8787`. Check it:

```
curl http://localhost:8787/health
```

### Put it on Cloudflare

```
npx wrangler login
npx wrangler d1 create npc-db
```

Copy the `database_id` it prints into `wrangler.jsonc`. Then:

```
npm run db:remote
npx wrangler secret put GAME_SECRET
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put ANTHROPIC_API_KEY
npm run deploy
```

Use long random values for `GAME_SECRET` and `ADMIN_TOKEN` (40+ characters),
and make them different from each other. `deploy` prints your backend address.

## Endpoints

Every game endpoint is `POST` with JSON and the header `x-game-secret`.

| Endpoint | When Roblox calls it | Calls Claude? |
|---|---|---|
| `/npc/register` | A player's world loads, once per NPC | No |
| `/npc/message` | A player says something to an NPC | Yes |
| `/npc/end-conversation` | The player walks away | Yes, once |
| `/npc/event` | The game sees something happen (a kill, a rescue) | No |
| `/session/end` | The player leaves | No |

`/npc/message` answers with:

```json
{ "say": "Aye, lead on.", "action": "follow", "target": "player" }
```

`action` is always one of: `none`, `move_to`, `follow`, `attack`, `flee`,
`give`, `refuse`, `safety_break`. `target` is always one of the ids you sent in
`scene.targets`, or `null`.

Admin endpoints are `GET` with the header `Authorization: Bearer <ADMIN_TOKEN>`.
They only read. The dashboard will use them.

| Endpoint | Shows |
|---|---|
| `/admin/sessions` | Every player session |
| `/admin/sessions/<id>` | Every NPC in that session: core and memories |
| `/admin/security` | The last 200 security events |

## How memory works

| Layer | Where | Lasts |
|---|---|---|
| Core (job, personality, family, generation, sire...) | `npcs.core` | Forever |
| Game events (the game saw it happen) | `memories`, source `game` | Forever |
| Chat memories (the NPC's own summary of a talk) | `memories`, source `chat` | Forever (18+ setting), or until the player leaves |
| Raw chat | `turns` | Until the conversation ends |

A chat memory is a filled-in form, never the player's words: who, an event type
from a fixed list, a mood from a fixed list, importance 1 to 10, and one short
note.

## The two 18+ switches

Both live in `wrangler.jsonc` and both are set for an 18+ game:

| Setting | Now | All-ages value | What it does |
|---|---|---|---|
| `KEEP_CHAT_MEMORY` | `"true"` | `"false"` | NPCs keep chat memories after the player leaves |
| `CONTENT_RATING` | `"restricted"` | `"all_ages"` | Dark horror tone instead of the family-safe prompt |

Keeping chat memories between sessions counts as cross-session AI memory on
Roblox. That requires the Restricted rating, which is age-verified 18+ only.
There is no 16+ option for it. Sexual content is never allowed at any setting,
and the safety break stays on.

## Security rules built in

- No secret, no entry. Nothing is stored and Claude is not called.
- If the secrets are not set on the server, every request is refused.
- Every id must be letters, digits, `_` or `-`. Everything else is refused.
- All database commands use placeholders, so text can never become SQL.
- A player can only touch their own session.
- Per player: 2 seconds between messages, 300 messages a day.
- Everyone together: 20,000 Claude calls a day. This is your spending cap.
  At Haiku prices that is about 3 dollars a day at most. Lower it while testing.
- Claude's answer is checked again: unknown actions become `none`, unknown
  targets are dropped, speech is cut to 200 characters.
- A safety break returns fixed, human-written text, and the chat is wiped.
- Angle brackets are stripped from all stored text. The dashboard must still
  show text as plain text. Stripping is the second layer, not the fix.
- Requests with a wrong secret are not written to the database, so a stranger
  cannot fill your log or use up your free write quota.

## Not built yet

- Fading: merging and dropping old, unimportant memories over time.
- NPC-to-NPC talk and gossip inside a session.
- The dashboard website.
- The operations agent (daily security report).
- Also set a monthly spend limit in the Claude Console. The cap in this code
  is a second safety net, not the only one.

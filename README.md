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
| `src/world.js` | **The world book**: where, when, who rules, the gods, the night. Every AI character gets the same one. Change the lore here, and only here |
| `src/lib.js` | The rules for talking: validation, rate limits, what the AI may return, the memory form |
| `src/errands.js` | **What a talk leads to**: the plan a villager carries out because of what was said, and how they remember how it went |
| `src/minds.js` | The rules for thinking: thoughts, plans, gossip, prayers, faith, and what it all may cost |
| `src/deeds.js`, `src/powers.js` | **The villagers' eyes**: everything somebody can be seen to do, and every god's power, in the words of one who stands there and sees it |
| `src/index.js` | The backend: endpoints for talking, the owner's pages |
| `src/mind-routes.js` | The endpoints for thinking, gossip and prayers |
| `src/common.js` | What both share: the database helpers, the limits, the Claude call |
| `schema.sql` | The database tables |
| `wrangler.jsonc` | Cloudflare settings |
| `test/` | Automated tests. Run them with `npm test` |
| `roblox/NpcBrain.luau` | The Roblox server module that calls the backend |

## What has been tested, and what has not

Tested (automated, passing):

- All the rules in `src/lib.js`, `src/minds.js` and `src/world.js`.
- Every endpoint, running in Cloudflare's real local runtime with a real local
  database. Claude is replaced by a fake in these tests.
- The real `wrangler dev` server starts and serves every endpoint.

Not tested yet:

- **Thinking, gossip and prayers with a real Claude.** Talking has been used in
  the game. The rest is tested against a fake Claude only, so what the villagers
  come up with, and what a thought really costs, is known once it has run with a
  real key. `GET /admin/spend` shows it.

## Setup

You need Node.js 22 or newer and a free Cloudflare account.

```
npm install
npm test
```

All tests should pass.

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
| `/npc/think` | A villager's turn to think (the answer says when the next turn is) | Yes |
| `/npc/told` | A villager's words were really spoken next to the listener | No |
| `/world/evening` | The fire is lit and people have gathered: what the skald tells tonight (`/world/evening/held` afterwards, no call) | Yes, once a game day |
| `/world/overheard` | The player comes near two villagers who stand apart: what they whisper | Yes |
| `/world/stone` | A dead villager's stone is raised (`/world/stones` lists those that stand, no call) | Yes, once for each dead |
| `/god/prayers` | A god wants to hear the prayers that still wait: each with the villager's trust in that god (0 to 10), their mood and how their earlier prayers fared, and under `answered` the newest twelve answers with the first thought the villager had afterwards | No |
| `/god/answer` | A god answered a prayer: `granted`, `sign`, `spoke`, `punished`, `refused` (heard, and told no) or `dream` | No |
| `/npc/errand` | What a villager said in a talk that they would do is done, came to nothing, or the other never came | No |
| `/npc/died` | Somebody is dead: their own memories and thoughts go, their kin and those who knew them remember the death | No |
| `/npc/raised` | A god called back one whose death is still held (`hold` on `/npc/died`): the death is taken back, and they and their kin remember it | No |
| `/god/voice` | A god speaks inside one head or many, or comes in a dream: each who hears remembers the words at once, and thinks them over in the next thought | No |
| `/session/end` | The player leaves | No |
| `/session/forget` | The player deleted that save in the game: its whole world goes. Cannot be undone | No |
| `/world/event` | Something happened that people talk about (a god seen, a body found, a far-off king dead) | No |
| `/world/story` | The player passed a checkpoint of the story | No |
| `/world/history` | The game wants the history of news and the story so far, for its own screens | No |

`/npc/message` answers with:

```json
{ "say": "Aye, lead on.", "action": "follow", "target": "player" }
```

`action` is always one of: `none`, `move_to`, `follow`, `attack`, `flee`,
`give`, `refuse`, `safety_break`. `target` is always one of the ids you sent in
`scene.targets`, or `null`.

In `scene` the game may also send `hour` (0 to 23) and `weather` (`clear`, `cloudy`,
`fog`, `rain`, `snow`, `storm`), so the character knows if it is dark. `speaker` says
who is talking: `self` (the player, also when it is left out), `wanderer` (Odin in
disguise), `rig` (Heimdall in disguise), `odin`, `thor`, `freyja`, `loki`, `heimdall`, `hel`,
one of the gods the game can raise (`vidar`, `vali`, `magni`, `modi`, `hermod`, `ull`,
`forseti`, `bragi`), or `odin_voice`, `thor_voice`, `freyja_voice`, `loki_voice` or
`heimdall_voice` when that god answers a prayer from afar and nobody is seen. A talk with a god is a talk of its own and is remembered as one. `as:<npcId>` is somebody who wears that character's
face (Loki does): the listener takes them for that one, and remembers it so.

When the character spoke first (a greeting in passing, a word after a bump) and the
player chooses to answer, send what the character said as `said` with the player's
first line. The character then answers as one who began the talk, and remembers it so.
`said` only counts on the first line of a talk.

### What a talk leads to

A talk is not only words. A game that can carry out a plan sends `plan: true` in `scene`, with `places` (where
one can go), `people` (the ids of those standing close by, the speaker among them), `folk` (every villager alive in
the world now) and `acts: true` if its villagers can do deeds to each other. The answer then looks like this:

```json
{ "say": "I will wait for you by the boats.", "action": "none", "target": null, "errandId": 12,
  "then": [ { "do": "wait", "at": "boathouse", "with": "4242", "say": "", "reply": "", "about": null } ] }
```

`then` is what the villager now does, in order, in the same shape as the steps of a thought (below): none when they
only stand and talk on, at most three. Besides the steps of a thought there are four that only a talk leads to:
`follow` (walk with the one spoken with), `wait` (go to `at`, or stay, until they come), `lead` (walk ahead of them to
`at`) and `fetch` (bring back the villager in `with`). `talk_to` a villager who is elsewhere is carrying word: it has
a `tellId` and is told like any gossip (`/npc/told`). The AI is told that its words and its deeds are one: what it
says it does is in `then`, and what is not there it does not claim to do. It still decides for itself.

The plan is kept as an errand (keys only, never anything that was said). While it lasts the villager's thoughts know
of it. When it is over the game calls `/npc/errand` with `{ sessionId, playerId, errandId, state, gameDay }`, where
`state` is `done`, `broken` or `stood_up` (they waited and nobody came), and the villager remembers that in the
backend's own words. `action` is then only `none`, `refuse` or `safety_break` (and `follow` or `flee` when the plan
begins with that, for an older game). A game that sends no `plan` gets the old answer.

Admin endpoints are `GET` with the header `Authorization: Bearer <ADMIN_TOKEN>`.
They only read. The dashboard will use them.

| Endpoint | Shows |
|---|---|
| `/admin/sessions` | Every player session |
| `/admin/sessions/<id>` | Every NPC in that session: core and memories |
| `/admin/security` | The last 200 security events |
| `/admin/spend` | What Claude has cost, day by day, and this month against the budget |

## Saves: one player, several worlds

A session is one save's world. The game names it `s_<playerId>` for a player's first save and `s_<playerId>_<n>` for later
ones, and never uses a save number twice, so a deleted save cannot come back as memories in a new one. `s_<playerId>_0` is a
scratch world the game uses when it could not read which save the player is in. Every table carries `session_id`, so nothing
crosses from one save to another or from one player to another; `test/worker-saves.test.js` shows it through the real routes.

- A new world whose id begins `s_` can only be made by the player it is named after (`sessionFitsPlayer` in `src/saves.js`).
  Worlds from before that rule keep working.
- `/session/forget` (`sessionId`, `playerId`) removes every row of that world and the world itself, also when it has ended. A
  world that is not there answers `{ ok: true, found: false }`. The player's own limits (`p:<playerId>`), the owner's security
  log and the month's spend are left. A new table with a `session_id` column must be added to `WORLD_TABLES` in
  `src/saves.js`: a test reads `schema.sql` and fails until it is.
- The dashboard shows which save each world is.

## Two lores that never mix

A world has a lore: which world book its people are told. Every world is told the ordinary book (`src/world.js`),
except a True Sky God save, whose world is named with the ending `_sky` (`s_<playerId>_<n>_sky`). Such a world is told
the sky book (`src/lore.js`): the long war of the gods is just over, Odin fell, Thor is king, and the player is the
smith's own child, whom everybody has known since the cradle. The sun burns the night folk there, where it only drains
them in the ordinary world. The lore is read from the world's id and from nothing
else, so it is fixed when the world is opened, costs no row, can never be changed by a request, and an ordinary world
can never be handed the sky book.

- **The book.** Every call for a sky world starts with the sky book, to the letter the same each time.
- **The words.** Everything else the AI reads calls the player "the newcomer". For a sky world this is turned to
  "Torstein's child" at the one door every call goes through, and the answer is turned back, so no other code knows
  of it. What the backend answers the game (news, pages) is worded the same way.
- **Who can be met.** In a sky world nobody prays to Odin, Loki or Heimdall, and a request that names one of them
  (or the two old men on the road, who are Odin and Heimdall) is refused with 400. The player's god shape there has
  the key `sky`, which is refused in every other world.
- **Who believes.** That god is new, and nobody believes in him at the start. The game keeps how far each villager has
  come to believe (0 to 100) and sends it with their thought as `scene.faith.sky`: no row, no extra call. From 20 they
  wonder, from 50 they believe and may pray to him (`pray_to` "sky", kept and answered like any other prayer), from 80
  he comes before the old gods. Everybody knows the name that is told of him; to believe he is a god is another thing.
  Nobody is made to say the name: each one addresses him, and everybody else, as their bond makes natural (lord, child,
  friend). Below 50 a prayer to him is not prayed, and in any other world the number is as if it was never sent.

### One who has powers of their own

A god can raise a mortal to a god under them, or lend one a power. The game keeps that, and says it with each talk and
thought of theirs as `scene.own` (the game's own fixed words, never anything typed; the backend keeps no row):

```
own = { under: "sky",                      // the god who raised them and is their lord (a god's key), or left out
        as: "god",                         // or "champion": a mortal still, lent a power. Left out: "god"
        title: "god of the wind",          // at most 80 characters
        powers: [ { id: "vindr_gust", name: "Gust", does: "throws one foe back with a wall of wind", on: "foe" } ],
        order: { what: "guard", on: "villager_Solveig", power: "vindr_gust" },   // the order they are under now, or left out
        foes: 2,                           // how many foes the game sees near them now (0 to 99), or left out
        will: ["seek_lord", "power", "strike", "contest"],   // what they may do unasked just now, in a thought. Left out: nothing
        free: ["vindr_gust"],              // which of their powers would do something now. Left out: all of them
        rivals: ["villager_Solveig"] }     // the other gods under the same lord who are free for a contest now (at most 8)
```

At most 8 powers: `id` a key, `name` 40 and `does` 120 characters, `on` one of `foe`, `living`, `place`, `self`.
`order.what` is one of `follow`, `ward`, `hold`, `guard`, `strike`, `use`. They are then told what they are, who raised
them, what each power does and what order they are under, and the answer of a talk (`then`) can carry four steps more:

- `guard` with a villager, or with the one they speak with (stay by them), or with nobody and `at` a place or null (keep watch there, or where they stand)
- `strike` with a villager or `"foes"` (whoever is a foe there: the game picks): only when their lord is the one speaking
- `contest` with one of `rivals`, or nobody (the game picks): only on their lord's word
- `power` with `power` = one of their own ids, and `with` (a villager, the one spoken with, or `"foes"`) or `at` (a place)
  as the power's aim says. A power aimed at a foe is loosed only on their lord's word.

A god who is not of the world (the sky god outside a sky world) is no lord there: it is as if `under` was left out, and
nothing is refused. Their lord speaks when the talk's `speaker` is the god in `under`. What their lord tells them to do they do. The game
carries the steps out and reports the errand as any other. `test/worker-own.test.js`.

The owner's page says which lore a world has. `test/worker-lore.test.js` holds the two apart.

### Of their own will

With `will`, a thought can carry four steps more: `contest` (a trial of powers in sport with one of `rivals`, before their lord, who says who was the better), `seek_lord` (they go to the one who raised them, wherever that is, and say what is in `say`; `with` is the lord's key, and `tellId` goes to `/npc/told` when it was said, so that they never come with the same thing twice), `power` (one of the powers in `free`) and `strike` (`with` is always `"foes"`). Of their own will they harm only foes: a villager is struck only on the lord's word, in a talk. The game keeps the pauses, by leaving a key out of `will`.

## Whims and pastimes

Most days a villager is up to something (`src/whims.js`): a bad verse they are proud of, a wrestling bout to settle, a goose in a dream. It is drawn from a list by who they are and which day it is, so it costs no call and no row, and it is the same in a thought and in a talk. One who was raised to a god has a list of their own. A line like that is left out when something grave has just happened.

A game that sends `scene.pastimes: true` may get six deeds more in the step `act`: `sing`, `dance`, `tale`, `boast` (with nobody, or somebody close by) and `wrestle`, `prank` (always with somebody). They are told back through the same sights as any other deed. The answer has a question of its own for it (`pastime`, `pastime_with`, `pastime_words`, always answered, mostly "none"), and the backend turns it into the step: asked for as an entry among the steps, the model talked about the song and left the step out. In a talk `pastime_with` is the one spoken with or somebody close by, so one villager can be told to wrestle another; with a god there is no bout, only a boast. Left to itself it hardly ever picks one, so in one waking hour of five (`moodOf`, drawn as a whim is) the thought says that the mood is on them for one of these.

## The world's own memory

The game tells the backend what has happened, and every villager knows it the next
time they think or talk. No AI call is made for this.

`/world/event` takes `kind` (one of the kinds in `src/news.js`; it only picks the
picture in the game's history tab), `text` (what the villagers have heard, up to 200
characters), `weight` (1 to 10), `gameDay`, and if wanted `title` (the headline in
the tab), `place`, and `far: true` for word from far away. A villager has the five
heaviest and freshest pieces in mind. Small things are forgotten after two weeks,
great ones (weight 9 and 10) never. News of weight 8 or more, today, lets a villager
who has already prayed pray once more.

Heavy news (weight 8 and up) is on every mind. Smaller news is on the mind of a share
of the villagers, by its weight, and always the same ones. In a talk a villager knows
all of it, but brings up by themselves only what is heavy and at most a day old; the
rest they speak of when asked for news.

Every thought and talk also lists who lives in the village and what they do (from
each character's `job`, and `works_at` if the game registers one), and a talk lists the
named places the game last sent with a thought. A villager who is asked the way then
points to real people and places instead of making some up.

`/npc/gone` (`npcId`, `gameDay`) says that a villager is dead and buried. They stay on
the others' list, marked as such, and nothing of theirs is deleted. Registering the
same id again takes the mark away.

A god's voice: `POST /god/voice` (`god`, `how`: `mind` or `dream`, `to`: a list of villager ids or `"all"`, `words`,
`gameDay`, and if the game knows them `from`, the key of the place where the god stood, and `awake: true` for a dream sent by day).
The words are what the player typed, so they are kept as chat is kept (a `chat` memory of weight 9, gone with the chat memories
when the session ends) and never stand in a sight or in the news. No AI is asked: the game then tells the villager's next thought the
sight `{ what: 'heard_voice', who, how }`, and the thought reads the words from the memories it has in hand and is told to decide
whether to obey (a place to come to is the step `watch` at that place). Heard by five or more, the village speaks of it (news of
kind `omen`, once a game day for each god and way). Answer: `{ ok, told, heard: [ids], many }`. A talk from afar sends
`scene.far` (`mind` or `dream`) on `/npc/message`.

Anything new in the game can be noticed: a sight `{ what: 'noticed', tip, who?, weight? }` in a thought's
`scene.sights` tells the villager "You notice: <tip>" in the thought that is asked anyway (no AI call of
its own). `tip` is the game's own fixed sentence, at most 160 letters, never anything a player typed. With
a `weight` of 1 to 8 it also stays as a memory. A `found_body` sight may carry `looks` (`charred`,
`bloodied`, `battered`, `pale`, `frozen`, `drowned`, `unmarked`). A kind of sight this backend does not
know is left out, not refused.

The hour of the gods: with `hold: true` on `/npc/died` the village is told and mourns at
once, and nothing of the dead one's own is deleted yet. The game counts one hour of play
and then sends the same death with `final: true`, which deletes it as below (and does
nothing to one who was called back meanwhile). Before that, `/npc/raised` (`npcId`,
`gameDay`, `by`, and the same `kin` and `knew`) takes the death back. A death that was
never held, or is final, answers 409 `too_late`.

`/npc/died` (`npcId`, `gameDay`, `how`, and if known `by`, `with`, `age`, `kin`, `knew`)
says that somebody died, once, at the moment of death. `how` is one of the game's keys
(`age`, `sickness`, `killed`, `god`, `blood`, `sun`, `stake`, `hunter`, `fire`, `beast`,
`cold`, `drowned`, `fell`, `storm`, `hunger`, `childbed`, `unknown`). `by` is whoever did
it and is sent only when the village knows: a villager, a god's key or the player's id
(told as "the newcomer"). `with` is the game's own name of a thing. `kin` is up to twelve
of `{ id, tie }`, where `tie` is what the dead one was to them (`father`, `mother`,
`husband`, `wife`, `son`, `daughter`, `brother`, `sister`, `kin`, `sire`, `childe`), and
`knew` up to twelve ids of those who knew them well.

Everything the dead one carried is deleted: memories, thoughts, beliefs, trust, faith,
prayers, talks and errands. What others remember of them stays, and so does their name.
Each of the kin and of those who knew them gets one memory of the death with its cause,
and when somebody is known to have done it the kin remember that of them too, which
counts in what the village makes of that one. One of the night folk leaves a little in
the blood: whoever had them as `sire` keeps three of their heaviest memories, marked as
not their own. The others' list then says "dead since day 12: old age". No AI is asked.
The answer is `{ ok, new, forgot, mourners, heirs }`, and saying it twice changes nothing.

`/world/story` takes `checkpoint` (an id), `title`, `gameDay`, and if wanted `knows`:
one or two sentences on what that step changes for the people of the village. A
checkpoint is reached once; sending it again changes nothing. The villagers have the
last three `knows` in mind.

`/world/history` answers with `events` (newest first) and `story` (in the order
reached).

The game writes these lines from its own fixed sentences. Never put in them what a
player typed or what an AI wrote: they are kept between sessions and read by every
villager. In a line the player is "the newcomer". The story's own secrets belong in
the game's scripts, not in this repository.

## How villagers think

`/npc/think` gets where the villager is, where they can go, who is near, the hour,
the weather and what just happened (`sights`, from a fixed list in `src/minds.js`).
It answers:

```json
{
  "mood": "afraid",
  "thought": "Leif never came home.",
  "steps": [
    { "do": "talk_to", "with": "villager_Aud", "say": "Leif is gone.", "reply": "Hush. Not here.", "about": "villager_Leif", "tellId": 12, "at": null },
    { "do": "go_home", "at": "home", "with": null, "say": "", "reply": "", "about": null }
  ],
  "prayer": { "id": 7, "god": "thor", "kind": "protection", "words": "Thor, keep the dead from my door." },
  "hail": "Stay indoors tonight, stranger.",
  "gasp": "Thor keep us!",
  "ifIBump": "Forgive me, my mind is elsewhere.",
  "ifBumped": "Watch where you walk!",
  "nextThinkIn": 45
}
```

`hail`, `gasp`, `ifIBump` and `ifBumped` are words the game can let the villager say at once,
with no new call: when the player walks close by, when something shocking is done in
front of them, when the villager walks into somebody, and when somebody walks into the villager. Any of them may be empty. The
sights `greeted_unanswered`, `bumped_by` and `bumped_into` tell the villager afterwards
what came of it.

`scene.people` are those close enough to walk over and talk to. `scene.sees` (may be
left out) are those in sight whom the villager does not go over to just now: they can
be hailed and watched, never walked up to. The game uses it to space out how often
somebody comes over to the player. The backend has a rule of its own on top: a
villager who has spoken with the player in the last ten minutes only sees them.

- **Everyone thinks, always.** A villager somebody can see gets a new thought every
  45 seconds, one nobody can see every 3 minutes. The game asks again after
  `nextThinkIn` seconds. Until the answer comes, and whenever there is none, the
  villager follows the game's own simple routine.
- **Gossip is real.** Nothing is known until the words are spoken: the game calls
  `/npc/told` with the `tellId` when the two stand together. A witness who is
  stopped before that takes it with them. A rumour weighs less each time it is
  passed on, so it dies out by itself.
- **Prayers are the villager's own choice**, to a god they choose, at most once a day
  unless something shakes them. `answer` is `granted`, `sign`, `spoke` or
  `punished`. No answer for two days is remembered as silence, and trust in that
  god cools a little. Thanks ask for nothing, so silence after them hurts nobody.
- **Secrets.** An AI can only give away what it has been told, and this repository is
  public. A secret that belongs to one character goes in that character's `core`,
  which the game sends, never in `src/world.js`.

## The villagers' eyes

Whatever somebody does in front of a villager, the game can tell it as a sight
with the whole of it: who, what, to whom, by what means.

```json
{ "what": "saw_deed", "who": "thor", "deed": "kill", "whom": "villager_Gorm", "power": "lightning" }
{ "what": "was_done", "who": "4242", "deed": "piss_on" }
{ "what": "saw_deed", "who": "odin", "deed": "power", "power": "makefolk" }
```

- `saw_deed` is for everybody who saw it, `was_done` for the one it was done to.
  `who` and `whom` are ids: the player's, a villager's, or a god's (`thor`,
  `wanderer`...). Left out, it is "somebody".
- `deed` is a key from `DEEDS` in `src/deeds.js`: `kill`, `strike`, `shove`,
  `insult`, `spit_on`, `piss_on`, `steal`, `set_fire`, `help`, `give`, `save`,
  `heal`, `raise_dead`, `make_life`, and about fifty more.
- `power` is the id of a god's power in the game. With the deed `power` it gives
  the sight its own words ("drove a chariot drawn by two goats across the sky");
  with `kill` it says by what means. All 223 powers of the game are in
  `src/powers.js`. `how` (from `HOWS`) says the means of an ordinary deed.
- **A key the backend has no words for is left out, never refused**, and a power
  nobody can see (a god who only looks or listens) is not told. So a newer game
  never makes the villagers fall silent.
- The thought that follows is about what was seen, and **the backend writes the
  lasting memory itself** (`saw_deed`, or `done_to_me`, which weighs one more):
  "I saw it myself: Thor killed Gorm with lightning out of the sky." The same
  words on the same day are one memory, and at most six things seen are kept for
  one villager in one day. These memories are the game's own words, so they stay
  when the player leaves.
- `scene.eyes: true` says that the game can show the steps `kneel`, `flee` and
  `attack` (with the id of the one they go at in `with`). An older game gets
  `watch` and `hide` instead.
- **A god who stands there** goes in `scene.people` or `scene.sees` by the god's id
  in place of the player's. The villager sees who it is (the two old men on the
  road, `wanderer` and `rig`, stay strangers), may go over (`talk_to` with that
  id) and is told that nobody goes on as if nothing were there.
- **One a god made** has `made_by` (the god's id) and `made_day` in their core.
  They know that they were never born and have no past, they are told how many
  days they have lived, and the others know it too.
- `reflexTable()` in `src/deeds.js` gives the game how each deed and power strikes
  those who see it (`horror`, `wonder`, `outrage`, `kindness`, `odd`, and a weight),
  so that the body can react before the thought has come.

A game that sends `scene.acts: true` may also get the step `act`: a villager does a deed from a short list (`ACTS` in `src/minds.js`: insult, mock, shove, threaten, spit_on, throw_at, help, give, feed, comfort, embrace, kiss) to a villager or the newcomer close by, with the deed's key in `deed`. The game shows it and tells it back through the same sights as any other deed, so everybody who saw it thinks about it and remembers.

## What the village makes of you

Every villager keeps memories of what they saw the newcomer (or a god who walks among them) do, and how it
left them feeling. Added up over the village, with the beliefs settled at night, that is a standing: liked,
loved, feared, dreaded, held in awe, spoken ill of, or hated (`src/repute.js`). Nothing new is stored, and what
was done more than ten game days ago is no longer counted. Every villager is told how the talk goes, also one
who saw nothing, and is told that their own eyes and beliefs weigh more. When the hated one stands alone among
several villagers, people dare what they would not dare alone. A feared god is brought gifts: the deeds `give`
and `feed` may be done to a god, and nothing else. The answer to `/npc/think` carries the word as `standing`
(or null), for the game to show.

## The world's book

A few villagers keep what is worth remembering (`src/book.js`). The game marks them in the sheet with
`core.keeper`: `skald` (verses of great deeds), `chronicler` (a plain record) or `seer` (what may come of it).
A keeper is told of the calling in every thought and talk. At a keeper's first thought of a game day with
something to tell (a happening of weight 6 or more, or a new story checkpoint, since their last page) one extra
call (tool `npc_page`, purpose `book` in `spend`) writes one page in their own voice. A page is written only
from the world's happenings and story checkpoints, which are the game's own sentences, and from the keeper's
own memories of deeds they saw, which the backend words from the game's keys; never from a talk, gossip, a
prayer or a belief. So pages hold nothing a player typed, and they are kept when a session ends.

`POST /world/book` with `{ sessionId, playerId }` returns `{ pages: [{ id, part, keeper, by, title, text, gameDay }] }`,
oldest first; `part` is `present` or `future`, and a verse has line breaks in `text`. It is AI text: the game
shows it through Roblox's text filter, like a spoken line. The past of the world's story is the game's own
fixed text and is not kept here.

### The evening: a tale by the fire, whispers, and stones over the dead

Three small things for the dark hours (`src/evening.js`, `src/evening-routes.js`). Each uses a tool form of its own, sent
alone, and its cost is written down under the purpose `evening` in `spend`. When money is short they are the first to go.

- `POST /world/evening` with `{ sessionId, playerId, gameDay, teller, present: [npcId] }` (at most 16 listeners) gives what
  the skald tells tonight: `{ id, form, title, lines, calls: [{ who, after, say }], about, teller, held, again }`. `lines`
  are spoken in order; `calls` are what listeners shout after line number `after`. `form` is `deed` when something has
  happened since the last telling (happenings, story checkpoints, deeds those present saw), else `riddle` (the last line is
  the answer) or `old_tale`. One a game day: asked again, the same comes back and costs nothing. Like a page of the book it
  is made only from what the game itself has told, so it is kept (table `evenings`).
- `POST /world/evening/held` with `{ sessionId, playerId, gameDay, id, present }` when it was told to the end: each who heard
  it remembers it, and so does the skald.
- `POST /world/overheard` with `{ sessionId, playerId, gameDay, a, b, hour?, about? }` gives what two villagers whisper:
  `{ id, about, lines: [{ who, say }], hush }`. They talk about whoever weighs most in what the two remember from the last
  days, or about `about` if the game asks for it, and not the same one again the next day. With nothing to whisper about the
  answer is `{ lines: null }` and Claude is not asked. `hush` is said when the one they speak of comes near. `id` goes to
  `/npc/told`, which may carry `caught` (the id of whoever came upon them): both then remember that they may have been heard.
  It is made from all they remember, talks too, so it lives in `tellings` and goes when the session ends.
- `POST /world/stone` with `{ sessionId, playerId, gameDay, npcId }` gives the runes over one who is dead:
  `{ npcId, name, line, words, by, gameDay, again }`. `line` says who raised it after whom (their nearest kin, else the
  village) in the backend's own words; `words` is cut by the AI, or a plain saying when it cannot be asked. Should
  a god call the dead one back (`/npc/raised`), the stone is gone, and those who raised it remember it. `POST /world/stones` with `{ sessionId, playerId }` gives those that stand.

All of it is AI text: the game shows it through Roblox's text filter, like any spoken line.

### The telling at the end

When the player ends the world's story, the game asks once for the whole saga (`src/telling.js`):
`POST /world/telling` with `{ sessionId, playerId, gameDay, own, past }`. `own` is the player's own stories in
order, `[{ title, kind, state, chapters: [{ title, told, day }] }]`, where `told` is the game's own fixed
sentence for a chapter that lies behind; `past` is the titles of the old lore the player has opened. A sentence
longer than 300 characters is cut, and beyond 120 chapters the oldest chapters of stories of kind `side` go first. The backend adds the
world's happenings and the keepers' pages, and one larger call (tool `npc_telling`, purpose `telling` in
`spend`) has the world's skald tell it to the player as "you" in three parts. The answer is
`{ title, by, gameDay, again, parts: [{ part: 'past' | 'present' | 'future', title, text }] }`. It is stored in
`sagas`: asking again the same game day gives the same telling and costs nothing, a later day tells it anew,
and a player gets at most three new tellings in a real day. With no money left or no answer from Claude the
game gets an error and tells the saga from its own sentences. Like the pages it holds nothing a player typed,
and it is kept when a session ends.

## When the village comes together

The backend calls a gathering when there is cause (`src/gatherings.js`): a **burial** when the game has
reported a villager buried, a **feast** in honour of the one the village has taken to its heart, and the
**thing** over a newcomer the village has come to hate (never over a god). One at a time, and only for a game
that sends `scene.gatherings: true` (it can bring the villagers together). The answer to
`/npc/think` carries it as `gathering: { id, kind, about }`; the game brings the villagers together, sends
`scene.gathering: true` with the thoughts of those who stand there (they are then told where they are and what
is fitting), and afterwards posts `/world/gathering` with `{ id, present: [npcId], gameDay }`. For the thing
the answer holds the verdict, reckoned from what each one who stood there remembers of the accused:
`outlawed` (at least three against, twice as many as for, and half of those present), `fined` (more against
than for), or `cleared`. Everyone who was there keeps a memory of it, the rest hear it as news, and for some
days every villager knows the verdict. A gathering the game never holds is dropped after a day. No call to Claude.

## The night walker's case

A mortal player can find out who in the village drinks blood at night (`src/case.js`, `src/case-routes.js`). The
game owns all of it: who it is, who saw what, what a proof is worth and how each one at the thing stands. The AI
only speaks.

- **Talk.** While a case is open the game sends `scene.case: { about, knows: [{ key, tip, hold }], secret, press }`
  with `/npc/message`, in its own fixed sentences. `hold` (`afraid`, `ashamed`, `trust`) is something they keep
  back and only hint at; `secret` is the hidden one, who lies. The answer's `told` is the key of the one thing
  they said just now, or `none`, and only then does the game write it in the player's book. `/npc/think` takes the
  same field, and tells only the hidden one anything.
- **`POST /world/accuse`** `{ sessionId, playerId, gameDay, accused, proofs }` calls a thing over that villager and
  answers `{ id }`, or 409 `busy` while another gathering is open. Proofs are at most three of the game's sentences.
- **`POST /world/judged`** `{ ..., id, verdict, truth, stances: { npcId: 'against' | 'for' | 'none' } }`: the game's
  verdict. Everyone who stood there, and the accused, keeps a memory of it, and it becomes news. `truth` is only
  told to villagers when the verdict was `outlawed` too: then it showed before all eyes.
- **`POST /world/sentence`** `{ ..., id, ending: 'staked' | 'banished' | 'spared', pardon: [npcId] }`: what was done,
  and who was outlawed wrongly before and is inside the law again.

The table `accusations` keeps it for the owner's page. No call to Claude in any of the three.

## How memory works

| Layer | Where | Lasts |
|---|---|---|
| Core (job, personality, family, generation, sire...) | `npcs.core` | Forever |
| Game events (the game saw it happen), and what a villager saw somebody do | `memories`, source `game` | Forever |
| Chat memories (the NPC's own summary of a talk) | `memories`, source `chat` | Forever (18+ setting), or until the player leaves |
| Gossip heard from others | `memories`, source `gossip` | Like chat memories. At most 40 for each villager, the weightiest are kept |
| What a villager has come to hold true about somebody | `beliefs` | Like chat memories. At most 12 for each villager, one for each person; a new one replaces the old |
| The last thought | `minds` | Until the next one |
| Prayers and trust in the gods | `prayers`, `faith` | Prayers like chat memories, trust forever |
| Raw chat | `turns` | Until the conversation ends, or the player leaves. A day at most if the game server crashed |

**Sleeping on it.** A memory is one thing that happened; a belief is what the villager has made of many
("Aud stood by me when it counted; I owe her"). At a villager's first thought of a new game day the backend
makes one extra call for them, after the answer has gone out: the memories since the last night are turned over,
and at most four beliefs are settled, each about one person, about themselves or about the village
(`src/nights.js`). The beliefs about those who are present, and the newest ones, go with every thought and
every talk, so a villager still knows where they stand with somebody long after the single memories have
faded. A day with fewer than two new memories settles nothing and costs nothing. The game sends nothing new
for this.

A chat memory is a filled-in form, never the player's words: who, an event type
from a fixed list, a mood from a fixed list, importance 1 to 10, and a short
note. In a talk the character has the last eight exchanges before it, and the
eight memories that weigh most just then.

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
- Everyone together: 20,000 talk and memory calls a day (`GLOBAL_DAILY`).
- Thinking has its own limits: 6,000 thoughts for each player a day and 60,000 for
  everyone. Before that limit, a player who has played for many hours that day gets
  slower villagers (half the pace after 2,000 thoughts, a quarter after 4,000).
  Before the game is open to others, lower `THINK_PER_PLAYER_DAILY` to about 1,500,
  so a few idle players cannot use up the money for everybody.
- `MONTHLY_BUDGET_USD` (200) is the real cap in this code. The backend writes down what
  every answer cost. Thinking may use 85 % of it and slows down when it runs ahead of
  the calendar. Talking may use the rest, and stops when all of it is gone. A call
  that failed on the way may cost a little without being counted, so also set a
  monthly spend limit in the Claude Console. That one is the ceiling that always holds.
- A Roblox user id is never sent to Claude. The player is "the newcomer" there.
- Nothing is written for a player who has left, also when Claude was still answering.
- Claude's answer is checked again: unknown actions become `none`, unknown
  targets are dropped, speech is cut to 200 characters.
- A safety break returns fixed, human-written text, and the chat is wiped.
- Angle brackets are stripped from all stored text. The dashboard must still
  show text as plain text. Stripping is the second layer, not the fix.
- Requests with a wrong secret are not written to the database, so a stranger
  cannot fill your log or use up your free write quota.

## Not built yet

- Fading: merging and dropping old, unimportant memories over time.
- One shared village for several players at once. Today every player has their own
  memories, and one session does the thinking.
- The operations agent (daily security report).

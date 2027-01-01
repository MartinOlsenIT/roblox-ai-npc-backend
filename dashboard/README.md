# NPC dashboard

A small private website for the game owner. It shows, from the NPC backend's
database:

- every player's world (session), with the player's Roblox name (looked up live, never stored)
- each NPC's core, its memory "beacons" (importance 1-10) and the conversation going on right now
- the security log (bad requests, wrong-session attempts, rate limits, safety breaks)
- what each villager is thinking right now and its mood, its faith in each god, its prayers (answered or still waiting) and the gossip it has passed on
- the telling at the end (the player's whole saga in three parts), what each villager has come to believe about people (settled each night), what the village as a whole makes of the player or a god (loved, feared, hated), the gatherings it has held with their verdicts, who is dead and buried, the world's own memory of what has happened, and the world's book (the verses, entries and foretellings its keepers have written)
- Claude calls and thoughts used today, and what Claude has really cost this month, day by day, against the monthly budget (`MONTHLY_BUDGET_USD`, 200 if unset)

It only reads the database. It never calls Claude and cannot change the game.
It is a separate Cloudflare Worker from `npc-backend`, so the two can be changed
and deployed on their own.

## Safety

- One password (Cloudflare secret `DASHBOARD_PASSWORD`, at least 16 characters).
  Without it, nobody gets in. Changing it logs out every browser.
- Login cookie: signed, HttpOnly, Secure, SameSite=Strict, 7 days.
- All text from the game or Roblox is escaped and shown as plain text. The pages
  carry no JavaScript, and the Content-Security-Policy forbids any.
- Logins from other websites are refused; search engines are told to stay out.

## Files

| File | What it is |
|---|---|
| `src/index.js` | Pages and routing |
| `src/auth.js` | Password check and login cookie |
| `src/html.js` | Escaping, page layout, styles |
| `src/repute.js` | What the village makes of somebody, reckoned as the backend does |
| `test/` | 18 automated tests (`npm test`) using the backend's schema |

## Deploy

```
npm install
npm test
npx wrangler secret put DASHBOARD_PASSWORD
npx wrangler deploy
```

If the backend's schema changes, copy its `schema.sql` to `test/backend-schema.sql`.

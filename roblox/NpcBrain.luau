-- NpcBrain: the only script that talks to your backend.
--
-- WHERE IT GOES: a ModuleScript in ServerScriptService. Never in
-- ReplicatedStorage or anywhere a client can read.
--
-- BEFORE IT WORKS:
--   1. Experience Settings > Security > turn on "Allow HTTP Requests".
--   2. Creator Dashboard > your game > Secrets > create "NPC_GAME_SECRET"
--      with the same value as GAME_SECRET on the backend, and set the
--      allowed domain to your backend's domain (not "*").
--   3. For testing in Studio: Experience Settings > Security > Local Secrets.
--   4. Put your backend address in BACKEND_URL below.
--
-- This is the script the game uses, with the address taken out.

local HttpService = game:GetService("HttpService")
local Players = game:GetService("Players")
local TextService = game:GetService("TextService")

local BACKEND_URL = "https://npc-backend.YOUR-SUBDOMAIN.workers.dev"
local COOLDOWN_SECONDS = 2 -- the backend enforces this too; this just saves a request
local MAX_MESSAGE_LENGTH = 300

local NpcBrain = {}

export type Scene = {
	place: string, -- an id like "village_gate"
	targets: { string }, -- ids the NPC may act on, e.g. { "player", "chapel" }
	gameDay: number,
	hour: number?, -- 0 to 23
	weather: string?, -- clear, cloudy, rain, storm, snow, fog
}

export type Reply = {
	say: string,
	action: string, -- none, move_to, follow, attack, flee, give, refuse, safety_break
	target: string?,
}

local lastMessageAt: { [number]: number } = {}
NpcBrain.lastError = nil :: string?

-- The session id is made here, on the server, from the player's user id.
local function sessionIdFor(player: Player): string
	return "s_" .. tostring(player.UserId)
end

-- quiet: the asker deals with a refusal itself (the villagers' thoughts are refused now and then, and that is as it should be).
local function post(path: string, body: { [string]: any }, quiet: boolean?): ({ [string]: any }?, number)
	local okSecret, secret = pcall(function()
		return HttpService:GetSecret("NPC_GAME_SECRET")
	end)
	if not okSecret then
		NpcBrain.lastError = "secret NPC_GAME_SECRET is missing"
		warn("[NpcBrain] secret NPC_GAME_SECRET is missing:", secret)
		return nil, 0
	end

	local okRequest, response = pcall(function()
		return HttpService:RequestAsync({
			Url = BACKEND_URL .. path,
			Method = "POST",
			Headers = {
				["Content-Type"] = "application/json",
				["x-game-secret"] = secret,
			},
			Body = HttpService:JSONEncode(body),
		})
	end)
	if not okRequest then
		NpcBrain.lastError = "request failed: " .. tostring(response)
		if not quiet then warn("[NpcBrain] request failed:", response) end
		return nil, 0
	end
	if response.StatusCode ~= 200 then
		NpcBrain.lastError = ("%s answered %d"):format(path, response.StatusCode)
		if not quiet then warn("[NpcBrain]", path, "answered", response.StatusCode, string.sub(response.Body or "", 1, 200)) end
	end

	local okJson, data = pcall(function()
		return HttpService:JSONDecode(response.Body)
	end)
	if not okJson or type(data) ~= "table" then
		return nil, response.StatusCode
	end
	return data, response.StatusCode
end

-- Runs text through Roblox's filter for one player. Returns nil if the filter
-- fails: text that could not be filtered is never shown.
local function filterFor(player: Player, text: string): string?
	local okResult, result = pcall(function()
		return TextService:FilterStringAsync(text, player.UserId)
	end)
	if not okResult then
		warn("[NpcBrain] filter failed:", result)
		return nil
	end
	local okText, filtered = pcall(function()
		return result:GetNonChatStringForUserAsync(player.UserId)
	end)
	if not okText then
		warn("[NpcBrain] filter failed:", filtered)
		return nil
	end
	return filtered
end

-- The same for words that everybody close by can read (a villager who speaks to a neighbour). One player alone: as for that player.
-- always: for everybody also then, since the words are kept and another may read them later.
function NpcBrain.filterForAll(player: Player, text: string, always: boolean?): string?
	if not always and #Players:GetPlayers() <= 1 then return filterFor(player, text) end
	local ok, clean = pcall(function()
		return TextService:FilterStringAsync(text, player.UserId):GetNonChatStringForBroadcastAsync()
	end)
	if not ok then
		warn("[NpcBrain] filter failed:", clean)
		return nil
	end
	return clean
end

-- ================================================================ the villagers' own lives (2026-12-24)

-- One villager thinks. Yields. The thought, and how many seconds until the next; or nil, how long to wait, and why:
-- "no_such_path" (a backend from before the villagers thought), "npc_not_found", "session_over", "cooldown", "player_daily",
-- "global_daily", "month_budget", "ai_unavailable", "unreachable".
function NpcBrain.think(player: Player, npcId: string, scene: { [string]: any }): ({ [string]: any }?, number?, string?)
	local data, status = post("/npc/think", {
		sessionId = sessionIdFor(player),
		playerId = tostring(player.UserId),
		npcId = npcId,
		scene = scene,
	}, true)
	local wait_ = data and type(data.nextThinkIn) == "number" and data.nextThinkIn or nil
	if data and status == 200 then return data, wait_, nil end
	if status == 0 then return nil, nil, "unreachable" end
	local why = data and (data.reason or data.error)
	if status == 404 and why ~= "npc_not_found" then why = "no_such_path" end
	return nil, wait_, type(why) == "string" and why or "refused"
end

-- What one villager told another has been said aloud, side by side: now the other knows it.
function NpcBrain.told(player: Player, tellId: number, gameDay: number)
	post("/npc/told", {
		sessionId = sessionIdFor(player), playerId = tostring(player.UserId), tellId = tellId, gameDay = gameDay,
	}, true)
end

-- The prayers no god has answered, newest first; nil when the backend does not say.
function NpcBrain.prayers(player: Player): { { [string]: any } }?
	local data, status = post("/god/prayers", { sessionId = sessionIdFor(player), playerId = tostring(player.UserId) }, true)
	return if data and status == 200 and type(data.prayers) == "table" then data.prayers else nil
end

-- A god has answered one: granted, sign, spoke or punished. Whoever prayed remembers it. False: it was answered already, or too old.
-- The second: whether the backend was reached at all.
function NpcBrain.answer(player: Player, prayerId: number, answer: string, gameDay: number): (boolean, boolean)
	local data, status = post("/god/answer", {
		sessionId = sessionIdFor(player), playerId = tostring(player.UserId), prayerId = prayerId, answer = answer, gameDay = gameDay,
	})
	return data ~= nil and status == 200 and data.answered == true, status == 200
end

-- Once per NPC per player. "core" never fades: job, personality, family...
-- Values must be text, numbers or true/false.
function NpcBrain.register(player: Player, npcId: string, name: string, kind: string, core: { [string]: any }): boolean
	local data, status = post("/npc/register", {
		sessionId = sessionIdFor(player),
		playerId = tostring(player.UserId),
		npcId = npcId,
		name = name,
		kind = kind,
		core = core,
	})
	return data ~= nil and status == 200
end

-- A player said something to an NPC. Yields. Returns nil when there is
-- nothing to show (too fast, filter failed, backend down).
-- speaker: whom the NPC sees: "self" (the newcomer), "wanderer", "odin", "thor", "freyja".
-- said: what the character said to the player just before, when the player's line is an answer to it. Only the backend's
-- own words go here (a line that came with a thought), never anything a player typed.
function NpcBrain.say(player: Player, npcId: string, message: string, scene: Scene, speaker: string?, said: string?): Reply?
	if type(message) ~= "string" or #message == 0 or #message > MAX_MESSAGE_LENGTH then
		return nil
	end

	local now = os.clock()
	local last = lastMessageAt[player.UserId]
	if last and now - last < COOLDOWN_SECONDS then
		return nil
	end
	lastMessageAt[player.UserId] = now

	local cleanMessage = filterFor(player, message)
	if not cleanMessage then
		return nil
	end

	local data, status = post("/npc/message", {
		sessionId = sessionIdFor(player),
		playerId = tostring(player.UserId),
		npcId = npcId,
		message = cleanMessage,
		scene = scene,
		speaker = speaker or "self",
		said = if type(said) == "string" and said ~= "" and #said <= 300 then said else nil,
	})
	if not data or status ~= 200 then
		return nil
	end

	local action = if type(data.action) == "string" then data.action else "none"
	local say = if type(data.say) == "string" then data.say else ""

	-- The safety message is fixed human-written text from the backend.
	-- Everything the AI wrote goes through Roblox's filter first.
	if action ~= "safety_break" and #say > 0 then
		say = filterFor(player, say) or ""
	end

	return {
		say = say,
		action = action,
		target = if type(data.target) == "string" then data.target else nil,
	}
end

-- The player walked away. The NPC writes its memory of the talk and the raw
-- chat is deleted on the backend.
function NpcBrain.endConversation(player: Player, npcId: string, gameDay: number)
	post("/npc/end-conversation", {
		sessionId = sessionIdFor(player),
		playerId = tostring(player.UserId),
		npcId = npcId,
		gameDay = gameDay,
	})
end

-- The GAME saw something happen (not chat). These memories are kept.
function NpcBrain.recordEvent(player: Player, npcId: string, eventType: string, aboutId: string, importance: number, gameDay: number)
	post("/npc/event", {
		sessionId = sessionIdFor(player),
		npcId = npcId,
		eventType = eventType,
		about = aboutId,
		importance = importance,
		gameDay = gameDay,
	})
end

-- The world's own memory (2026-12-24): news that every villager hears of, and how far the story has come. No AI call is made for
-- these. The lines are the GAME's own sentences: never what a player typed or an AI said.
-- ev: kind, title, text, place, weight (1-10), far, gameDay. Returns the news's id, or nil and the answer's number.
function NpcBrain.worldEvent(player: Player, ev: { [string]: any }): (number?, number)
	local data, status = post("/world/event", {
		sessionId = sessionIdFor(player), playerId = tostring(player.UserId),
		kind = ev.kind, title = ev.title, text = ev.text, place = ev.place or "", weight = ev.weight, far = ev.far == true, gameDay = ev.gameDay,
	}, true)
	return if data and status == 200 and type(data.id) == "number" then data.id else nil, status
end

-- A checkpoint of the story is reached. knows: what that changes for the villagers ("" = nothing). Sending one again changes nothing.
function NpcBrain.story(player: Player, checkpoint: string, title: string, knows: string, gameDay: number): (boolean, number)
	local data, status = post("/world/story", {
		sessionId = sessionIdFor(player), playerId = tostring(player.UserId),
		checkpoint = checkpoint, title = title, knows = knows, gameDay = gameDay,
	}, true)
	return data ~= nil and status == 200 and data.ok == true, status
end

-- Everything this world remembers: events (newest first) and story (in the order reached). Nil: not reached, or no such world yet.
function NpcBrain.history(player: Player): ({ [string]: any }?, number)
	local data, status = post("/world/history", { sessionId = sessionIdFor(player), playerId = tostring(player.UserId) }, true)
	return if data and status == 200 and type(data.events) == "table" and type(data.story) == "table" then data else nil, status
end

-- A villager is dead and buried (2026-12-24). The others keep the name and know that they are gone. Nothing of theirs is deleted.
function NpcBrain.gone(player: Player, npcId: string, gameDay: number): (boolean, number)
	local data, status = post("/npc/gone", { sessionId = sessionIdFor(player), playerId = tostring(player.UserId), npcId = npcId, gameDay = gameDay }, true)
	return data ~= nil and status == 200 and data.ok == true, status
end

Players.PlayerRemoving:Connect(function(player: Player)
	lastMessageAt[player.UserId] = nil
	post("/session/end", {
		sessionId = sessionIdFor(player),
		playerId = tostring(player.UserId),
	})
end)

return NpcBrain

--!strict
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
-- STATUS: example code. NOT tested yet: it has not been type-checked or run
-- inside Roblox. Expect to fix small things the first time you run it.

local HttpService = game:GetService("HttpService")
local Players = game:GetService("Players")
local TextService = game:GetService("TextService")

local BACKEND_URL = "https://npc-backend.YOUR-SUBDOMAIN.workers.dev"
local COOLDOWN_SECONDS = 2 -- the backend enforces this too; this just saves a request
local MAX_MESSAGE_LENGTH = 300

local NpcBrain = {}

export type Scene = {
	place: string, -- an id like "village_gate"
	targets: { string }, -- ids the NPC may act on, e.g. { "player", "chapel", "guard_02" }
	gameDay: number,
}

export type Reply = {
	say: string,
	action: string, -- none, move_to, follow, attack, flee, give, refuse, safety_break
	target: string?,
}

local lastMessageAt: { [number]: number } = {}

-- The session id is made here, on the server, from the player's user id.
-- It never comes from anything the player typed.
local function sessionIdFor(player: Player): string
	return "s_" .. tostring(player.UserId)
end

local function post(path: string, body: { [string]: any }): ({ [string]: any }?, number)
	local okSecret, secret = pcall(function()
		return HttpService:GetSecret("NPC_GAME_SECRET")
	end)
	if not okSecret then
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
		warn("[NpcBrain] request failed:", response)
		return nil, 0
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
--
-- NOTE: Roblox's page on AI in games names TextChatService as the route for
-- AI text. Read that page before you publish and adjust this if needed.
local function filterFor(player: Player, text: string): string?
	local okResult, result = pcall(function()
		return TextService:FilterStringAsync(text, player.UserId)
	end)
	if not okResult then
		warn("[NpcBrain] filter failed:", result)
		return nil
	end
	local okText, filtered = pcall(function()
		return (result :: TextFilterResult):GetNonChatStringForUserAsync(player.UserId)
	end)
	if not okText then
		warn("[NpcBrain] filter failed:", filtered)
		return nil
	end
	return filtered
end

-- Call once per NPC when a player's world loads. "core" is the part of the
-- NPC that never fades: job, personality, family, generation, sire, clan...
-- Values must be text, numbers or true/false.
function NpcBrain.register(player: Player, npcId: string, name: string, kind: "vampire" | "mortal", core: { [string]: any }): boolean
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
-- Call this from your own RemoteEvent handler ON THE SERVER, and never trust
-- npcId from the client without checking the player is actually near that NPC.
function NpcBrain.say(player: Player, npcId: string, message: string, scene: Scene): Reply?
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
	})
	if not data or status ~= 200 then
		return nil
	end

	local action = if type(data.action) == "string" then data.action else "none"
	local say = if type(data.say) == "string" then data.say else ""

	-- The safety message is fixed text from the backend, written by a human.
	-- Everything else the AI wrote goes through Roblox's filter first.
	if action ~= "safety_break" and #say > 0 then
		say = filterFor(player, say) or ""
	end

	return {
		say = say,
		action = action,
		target = if type(data.target) == "string" then data.target else nil,
	}
end

-- The player walked away from the NPC. The NPC writes its memory of the talk
-- and the raw chat is deleted.
function NpcBrain.endConversation(player: Player, npcId: string, gameDay: number)
	post("/npc/end-conversation", {
		sessionId = sessionIdFor(player),
		playerId = tostring(player.UserId),
		npcId = npcId,
		gameDay = gameDay,
	})
end

-- The GAME saw something happen (not chat). These memories are kept.
-- eventType must be one the backend knows, e.g. "attacked_by", "helped_by",
-- "fed_on_by", "witnessed_feeding", "witnessed_death", "gift_from".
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

-- Tells the backend the player left. Raw chat is always wiped. Chat memories
-- are kept or wiped depending on KEEP_CHAT_MEMORY on the backend.
Players.PlayerRemoving:Connect(function(player: Player)
	lastMessageAt[player.UserId] = nil
	post("/session/end", {
		sessionId = sessionIdFor(player),
		playerId = tostring(player.UserId),
	})
end)

return NpcBrain

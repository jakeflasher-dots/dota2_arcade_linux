-- Model Viewer (throwaway demo). Handwritten plain Lua, no TypeScript.
-- Client sends "mv_spawn" {u = "mv_<key>", keep = 0|1} and "mv_clear" {}.
-- Server replies "mv_spawned" {u, ent, x, y, z} or "mv_error" {u, msg}.

if MV == nil then
	MV = {}
end

local GRID_COLS = 6
local GRID_STEP = 320
local FORWARD_OFFSET = 450
local DUMMY_OFFSET = 350

function Precache(context)
	-- Units are precached on demand via PrecacheUnitByNameAsync (including patched mv_patched/*.vmdl creeps).
end

function Activate()
	MV.units = {}
	MV.gen = 0
	MV.anchor = nil

	GameRules:SetCustomGameTeamMaxPlayers(DOTA_TEAM_GOODGUYS, 1)
	GameRules:SetCustomGameTeamMaxPlayers(DOTA_TEAM_BADGUYS, 0)
	GameRules:EnableCustomGameSetupAutoLaunch(true)
	GameRules:LockCustomGameSetupTeamAssignment(true)
	GameRules:SetCustomGameSetupAutoLaunchDelay(0.2)
	GameRules:SetHeroSelectionTime(0.5)
	GameRules:SetStrategyTime(0)
	GameRules:SetShowcaseTime(0)
	GameRules:SetPreGameTime(0.25)
	GameRules:SetPostGameTime(30)
	GameRules:SetSameHeroSelectionEnabled(true)
	GameRules:SetCreepSpawningEnabled(false)
	GameRules:SetGoldPerTick(0)
	GameRules:SetTimeOfDay(0.5)

	local mode = GameRules:GetGameModeEntity()
	mode:SetCustomGameForceHero("npc_dota_hero_wisp")
	mode:SetFogOfWarDisabled(true)
	mode:SetUnseenFogOfWarEnabled(false)
	mode:SetDaynightCycleDisabled(true)
	mode:SetBuybackEnabled(false)
	mode:SetRecommendedItemsDisabled(true)
	mode:SetAnnouncerDisabled(true)
	mode:SetKillingSpreeAnnouncerDisabled(true)
	mode:SetUseDefaultDOTARuneSpawnLogic(false)

	ListenToGameEvent("game_rules_state_change", function()
		if GameRules:State_Get() == DOTA_GAMERULES_STATE_CUSTOM_GAME_SETUP and PlayerResource:IsValidPlayerID(0) then
			PlayerResource:SetCustomTeamAssignment(0, DOTA_TEAM_GOODGUYS)
		end
	end, nil)

	CustomGameEventManager:RegisterListener("mv_spawn", function(_, data)
		MV.OnSpawn(data)
	end)
	CustomGameEventManager:RegisterListener("mv_clear", function(_, data)
		MV.Clear()
	end)
	CustomGameEventManager:RegisterListener("mv_dummy", function(_, data)
		MV.SpawnDummy(data.PlayerID, nil)
	end)
	CustomGameEventManager:RegisterListener("mv_attack", function(_, data)
		MV.AttackDummy()
	end)
end

-- Dummy sits in front of the last spawned unit (or the anchor) on the enemy team so units can attack it.
function MV.DummyPos(playerID)
	local last = MV.units and MV.units[#MV.units]
	if last and not last:IsNull() then
		local fwd = last:GetForwardVector()
		fwd.z = 0
		if fwd:Length2D() < 0.01 then
			fwd = Vector(0, -1, 0)
		end
		return last:GetAbsOrigin() + fwd:Normalized() * DUMMY_OFFSET
	end
	local anchor = MV.anchor or MV.ComputeAnchor(playerID or 0)
	return anchor + Vector(0, -DUMMY_OFFSET, 0)
end

function MV.SpawnDummy(playerID, pos)
	pos = GetGroundPosition(pos or MV.DummyPos(playerID), nil)
	PrecacheUnitByNameAsync("mv_dummy", function()
		if MV.dummy and not MV.dummy:IsNull() then
			FindClearSpaceForUnit(MV.dummy, pos, true)
			return
		end
		local d = CreateUnitByName("mv_dummy", pos, true, nil, nil, DOTA_TEAM_BADGUYS)
		if d and not d:IsNull() then
			d:SetForwardVector(Vector(0, 1, 0))
			MV.dummy = d
		end
	end, playerID or 0)
end

function MV.AttackDummy()
	if not (MV.dummy and not MV.dummy:IsNull()) then
		return
	end
	for _, unit in ipairs(MV.units or {}) do
		if unit and not unit:IsNull() and unit:IsAlive() then
			ExecuteOrderFromTable({
				UnitIndex = unit:entindex(),
				OrderType = DOTA_UNIT_ORDER_ATTACK_TARGET,
				TargetIndex = MV.dummy:entindex(),
				Queue = false,
			})
		end
	end
end

function MV.Clear()
	MV.gen = (MV.gen or 0) + 1
	for _, unit in ipairs(MV.units or {}) do
		if unit and not unit:IsNull() then
			UTIL_Remove(unit)
		end
	end
	MV.units = {}
	MV.anchor = nil
	CustomGameEventManager:Send_ServerToAllClients("mv_cleared", {})
end

function MV.ComputeAnchor(playerID)
	local hero = PlayerResource:GetSelectedHeroEntity(playerID)
	if hero and not hero:IsNull() then
		local fwd = hero:GetForwardVector()
		fwd.z = 0
		if fwd:Length2D() < 0.01 then
			fwd = Vector(0, 1, 0)
		end
		return hero:GetAbsOrigin() + fwd:Normalized() * FORWARD_OFFSET
	end
	local start = Entities:FindByClassname(nil, "info_player_start_goodguys")
	if start then
		return start:GetAbsOrigin() + Vector(0, FORWARD_OFFSET, 0)
	end
	return Vector(0, 0, 0)
end

function MV.SendError(player, name, msg)
	if player then
		CustomGameEventManager:Send_ServerToPlayer(player, "mv_error", { u = tostring(name), msg = msg })
	end
end

function MV.OnSpawn(data)
	local playerID = data.PlayerID
	if playerID == nil then
		return
	end
	local player = PlayerResource:GetPlayer(playerID)
	local name = data.u
	if type(name) ~= "string" or string.sub(name, 1, 3) ~= "mv_" or #name > 64 then
		MV.SendError(player, name, "invalid unit name")
		return
	end
	local keep = (data.keep == nil) or (tonumber(data.keep) ~= 0)

	if not keep then
		MV.Clear()
	end
	if MV.anchor == nil then
		MV.anchor = MV.ComputeAnchor(playerID)
	end
	local gen = MV.gen

	PrecacheUnitByNameAsync(name, function()
		if gen ~= MV.gen then
			return -- cleared or superseded while precaching
		end
		local idx = #MV.units
		local col = idx % GRID_COLS
		local row = math.floor(idx / GRID_COLS)
		-- First unit sits on the anchor; kept units fill a grid to the right / further away.
		local pos = GetGroundPosition(MV.anchor + Vector(col * GRID_STEP, row * GRID_STEP, 0), nil)

		local hero = PlayerResource:GetSelectedHeroEntity(playerID)
		local unit = CreateUnitByName(name, pos, true, hero, hero, DOTA_TEAM_GOODGUYS)
		if unit == nil or unit:IsNull() then
			MV.SendError(player, name, "CreateUnitByName failed")
			return
		end
		unit:SetControllableByPlayer(playerID, true)
		unit:SetForwardVector(Vector(0, -1, 0))
		local kv = GetUnitKeyValuesByName(name)
		if kv and kv.skin ~= nil then
			local n = tonumber(kv.skin)
			if n then
				unit:SetSkin(n)
			else
				unit:SetMaterialGroup(tostring(kv.skin))
			end
		end
		-- Event-gated rigs (Diretide Roshan) only idle under an activity modifier.
		if kv and type(kv.MV_IdleMods) == "string" then
			for mod in string.gmatch(kv.MV_IdleMods, "%S+") do
				unit:AddActivityModifier(mod)
			end
		end
		-- Models without any ACT_DOTA_IDLE: best-effort play their first looping sequence.
		if kv and type(kv.MV_LoopSeq) == "string" and kv.MV_LoopSeq ~= "" then
			unit:SetSequence(kv.MV_LoopSeq)
		end
		unit:AddNewModifier(unit, nil, "modifier_invulnerable", {})
		table.insert(MV.units, unit)
		if not (MV.dummy and not MV.dummy:IsNull()) then
			MV.SpawnDummy(playerID, nil)
		end

		local uid = (kv and type(kv.MV_UID) == "string" and kv.MV_UID ~= "") and kv.MV_UID or ("#M_MV" .. string.gsub(name, "^mv_m", ""))
		local hb = tonumber(kv and kv.HealthBarOffset) or 200
		local o = unit:GetAbsOrigin()
		if player then
			CustomGameEventManager:Send_ServerToPlayer(player, "mv_spawned", {
				u = name,
				uid = uid,
				ent = unit:entindex(),
				hb = hb,
				x = o.x,
				y = o.y,
				z = o.z,
				count = #MV.units,
				keep = keep and 1 or 0,
			})
		end
	end, playerID)
end

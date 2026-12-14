-- Run after ./arcade build outworld_tavern --skip-maps from the repository root.
-- luajit tests/test_tavern_runtime.lua server
-- luajit tests/test_tavern_runtime.lua client
-- Exercise the emitted TSTL modules in independent VMs with inert engine types.
package.path = "addons/outworld_tavern/game/scripts/vscripts/?.lua;" .. package.path
assert(arg[1] == "server" or arg[1] == "client")
function IsServer() return arg[1] == "server" end
function IsClient() return not IsServer() end
local frame, reads = 1, 0
function GetFrameCount() return frame end
function Vector(x, y, z) return { x=x, y=y, z=z } end
function QAngle(x, y, z) return Vector(x, y, z) end
DOTA_TEAM_GOODGUYS, DOTA_TEAM_BADGUYS = 2, 3
DAMAGE_TYPE_PHYSICAL, DAMAGE_TYPE_MAGICAL, DAMAGE_TYPE_PURE = 1, 2, 4
DOTA_DAMAGE_FLAG_NO_SPELL_AMPLIFICATION, DOTA_DAMAGE_FLAG_NO_DAMAGE_MULTIPLIERS = 1024, 512
DOTA_DAMAGE_FLAG_NO_SPELL_LIFESTEAL, DOTA_DAMAGE_FLAG_REFLECTION = 4096, 16
-- Unused enum entries need distinct identifiers for dispatch table creation.
local id = 10000
setmetatable(_G, { __index = function(t, key)
    if type(key) == "string" and key:match("^[A-Z][A-Z_0-9]+$") and key:find("_") then
        id = id + 1
        rawset(t, key, id)
        return id
    end
end })
CustomNetTables = {GetTableValue = function(_, name, key)
    reads = reads + 1
    return {name=name, key=key, stat="~#0.225"}
end}
if IsClient() then require("addon_game_mode_client") else require("GameMode") end
print("PASS", arg[1], "module startup")

local new = require("lualib_bundle").__TS__New
local adapter = require("lib.dota_ts_adapter")
local function subclass(base)
    local cls = require("lualib_bundle").__TS__Class()
    require("lualib_bundle").__TS__ClassExtends(cls, base)
    return cls
end
local blank = subclass(adapter.BaseModifier)
local function mount(cls)
    adapter:registerModifier("stub.ts","modifier_test_initializer")(nil, cls, {})
    return modifier_test_initializer
end
assert(mount(blank).OnCreated == nil)
local parent = subclass(blank)
function parent.prototype:____constructor() self.seen = 1 end
local child = subclass(parent)
local instance = {}
mount(child).OnCreated(instance, {})
assert(instance.seen == 1, "inherited initializer missing")
function child.prototype:OnCreated(data) self.seen = self.seen + data.n end
mount(child).OnCreated(instance, {n=2})
assert(instance.seen == 3)
assert(mount(blank).OnCreated == nil, "old callback leaked on reload")
for _, base in ipairs({adapter.BaseAbility,adapter.BaseItem}) do
    local ab = subclass(base)
    adapter:registerAbilityClass("test_initializer", ab)
    assert(test_initializer.Spawn == nil)
    function ab.prototype:____constructor() self.hits = 0 end
    function ab.prototype:Spawn() self.hits = self.hits + 1 end
    adapter:registerAbilityClass("test_initializer", ab)
    test_initializer:Spawn()
    assert(test_initializer.hits == 1)
end

local wire = require("shared.number_wire")
for _,n in ipairs({0.024,0.225,0.1,5/6,1.0000000000000002,6.4,1e14,1e-14,-1.7e30,
                   2147483647,2147483648,-2147483649,9007199254740991,1e-300,5e-324}) do
    local raw = {id=17, child={v=n}, text="~#5",[3]={prob=0.6}}
    local encoded = wire:packNumbers(raw)
    assert(raw.child.v == n and raw.text == "~#5" and encoded.id == 17)
    assert(tonumber(wire:numberText(n)) == n)
    if n < -2147483648 or n > 2147483647 or n ~= math.floor(n) then
        assert(type(encoded.child.v) == "string")
    end
    local decoded = wire:unpackNumbers(encoded)
    assert(decoded.text == raw.text and decoded.child.v == n and decoded[3].prob == 0.6)
end
assert(not pcall(wire.numberText,nil,math.huge))
assert(not pcall(wire.numberText,nil,0/0))
for _, bad in ipairs({"12bad","0xA","1e-999"," 1","1 ","1e+","+","-inf"}) do
    assert(not pcall(wire.unpackNumbers,nil,{broken="~#"..bad}))
end
if IsClient() then
    assert(not __otUnitStateSoA)
    assert(CustomNetTables:GetTableValue("a,b","c").stat == 0.225)
    assert(CustomNetTables:GetTableValue("a,b","c").key == "c")
    assert(CustomNetTables:GetTableValue("a","b,c").key == "b,c" and reads == 2)
    frame = frame + 1
    assert(CustomNetTables:GetTableValue("a,b","c").stat == 0.225 and reads == 3)
    package.loaded.addon_game_mode_client = nil
    require("addon_game_mode_client")
    assert(CustomNetTables:GetTableValue("a","b,c").stat == 0.225 and reads == 4)
    print("PASS client callback inheritance, numeric transport, frame caching and reload")
    return
end

local function noop() end
local function no() return false end
local function yes() return true end
local function body(i)
    return {
        hp=10, max=20, gain=0, IsNull=no, IsAlive=yes, IsIllusion=no, IsBuilding=no, IsOther=no,
        entindex=function() return i end, GetTeamNumber=function() return DOTA_TEAM_GOODGUYS end,
        GetHealth=function(self) return self.hp end, GetMaxHealth=function(self) return self.max end,
        HasModifier=function(self,name) return self.blocked and name=="modifier_ice_blast" end,
        Heal=function(self,x) self.gain = self.gain + x self.hp = math.min(self.max, self.hp + x) end,
        GetItemInSlot=noop, GetPrimaryAttribute=function() return 0 end, FindAbilityByName=noop,
        GetAbilityCount=function() return 0 end, FindModifierByName=noop, GetSpellAmplification=function() return 0.5 end,
    }
end
local soa = require("core.unit_state_soa")
local S = soa.UnitStateSoA
local credits = require("shared.health_credit")
local unit, k, alt = body(52), {}, {}
for i=1,9 do credits:healFromEffect(k,unit,0.1) end
assert(unit.hp == 10)
credits:healFromEffect(k,unit,0.1)
assert(unit.hp == 11)
credits:healFromEffect(k,unit,0.8)
credits:healFromEffect(alt,unit,0.8)
assert(unit.hp == 11)
unit.blocked = true
credits:healFromEffect(k,unit,0.8)
assert(unit.hp == 11)
unit.blocked = false
credits:healFromEffect(k,unit,0.8)
assert(unit.hp == 12)
credits:releaseHealCredit(k,unit)
credits:healFromEffect(k,unit,0.8)
assert(unit.hp == 12)
unit.hp = 19
credits:healFromEffect(k,unit,0.8)
assert(unit.hp == 20 and S.healCredits[52].effects[k] == nil)
unit.hp = 10
credits:healFromEffect(k,unit,0.4)
assert(unit.hp == 10)
local reused = body(52)
credits:healFromEffect(k,reused,0.6)
assert(reused.hp == 10 and S.healCredits[52].body == reused)
for i=1,5 do
    assert(credits:takeHealthCost(alt,reused,0.4,10,"cost") == ((i==3 or i==5) and 1 or 0))
end
assert(credits:takeHealthCost(alt,reused,1,0,"cost") == 0)
assert(credits:takeHealthCost(alt,reused,1,0.8,"cost") == 0)
assert(credits:takeHealthCost(alt,reused,1,0.8,"cost") == 0)
assert(credits:takeHealthCost(alt,reused,0.4,10,"cost") == 1)
soa:resetUnitSlot(52)
assert(S.healCredits[52] == nil)
print("PASS repeated fractional healing, blockers, overheal, delayed debit, release and entity reuse")

local num = require("core.numeric_text")
local balance = require("data.balance_generated").BALANCE
local gm = setmetatable({IsCommanderReady=no, goldInitializedOnPlayer=true, phase="PREP"},
    {__index=require("GameMode").GameMode.prototype})
local native = 0
PlayerResource = {IsValidPlayerID=yes, GetGold=function() return native end,
    SetGold=function(_,id,amount,reliable) if reliable then native=amount end end}
gm:SetUnifiedGold(balance.economy.normalStartGold)
assert(num:goldText(gm.gold) == "12" and gm.gold == 12 and native == 12)
native = native - 11
gm:PullEngineGoldDelta()
assert(num:goldText(gm.gold) == "1" and gm.gold == 1 and native == 1)
for i=1,10 do gm:AddUnifiedGold(1) end
assert(gm.gold == 11 and native == 11)
assert(not gm:TrySpendUnifiedGold(12))
assert(gm:TrySpendUnifiedGold(11) and gm.gold == 0 and native == 0)
local cap = balance.economy.nativeGoldLimit
gm:SetUnifiedGold(cap + 12)
native = native - 11
gm:PullEngineGoldDelta()
gm:PullEngineGoldDelta()
assert(gm.gold == cap + 1 and native == cap)
assert(math.floor(11 * 75 / 100) == 8)
local n = 0
for i=1,100 do n = num:addDecimal(n,0.225) end
assert(n == 22.5)
print("PASS whole-integer wallet including 12 - 11, native cap, floored 75% refund and Forge sums")

local f5 = require("shared.attr_damage_scaling_shared")
local ledger = require("core.attribute_bonus_ledger")
local idx = unit:entindex()
assert(f5:computeHeroEffectiveAttr(0,1,0.6,0.6)==1.42)
assert(f5:computeHeroCurveInput(0,1,0.6,0.6)==7.1)
for _=1,2 do ledger:commitAttributeBonuses(unit,1,0.6,0.6) end
assert(S.attrSpellAmpFrac[idx] == f5:computeAttrSpellAmpPct(0,1,0.6,0.6)/100)
assert(S.attrItemPotencyFrac[idx] == f5:computeAttrItemPotencyPct(0,1,0.6,0.6)/100)
local amp = S.attrSpellAmpFrac[idx]*100
assert(amp ~= math.floor(amp))
ledger:commitAttributeBonuses(unit,1,0.6,0.6,true)
assert(S.attrSpellAmpFrac[idx]==0 and S.attrItemPotencyFrac[idx]>0)
ledger:commitAttributeBonuses(unit,0,0,0)
assert(S.attrSpellAmpFrac[idx]==0 and S.attrItemPotencyFrac[idx]==0)

local hub = new(require("core.combat_damage_hub").CombatDamageHub)
local item = {IsItem=yes, IsNull=no, GetAbilityName=function() return "item_ot_tw_dagon_5" end}
local values = require("shared.item_base_values_generated").ITEM_BASE_VALUES.item_ot_tw_dagon_5
assert(values.damage == 150 and values.bonus_potency == 15 and values.charge_pct == 180)
S.flags[idx] = 1
S.equipItemPotencyFrac[idx] = values.bonus_potency/100
assert(hub:applySourceScaling(150,unit,idx,51,60,item,DOTA_DAMAGE_FLAG_NO_SPELL_AMPLIFICATION,2)==172.5)
assert(hub:applySourceScaling(150*1.5,unit,idx,51,60,item,0,2)==172.5)
local changedBody = body(idx)
function changedBody:GetSpellAmplification() return 0.25 end
assert(hub:applySourceScaling(150*1.25,changedBody,idx,51,60,item,0,2)==172.5)
local csv = hub:formatSourcesCsv({a={phys=0.024,mag=0,pure=0,hits=1,kind="a"}})
assert(csv == "a:0.024:0:0:1:a")
local tw = require("items.ot_timewarped_common")
local a,b = {},{}
tw:setUnitLifesteal(unit,a,0.1,0.001)
tw:setUnitLifesteal(unit,b,0.2,0)
tw:setUnitLifesteal(unit,b,0.2,0)
tw:setUnitLifesteal(unit,b,0,0)
assert(S.attackLifestealPct[idx]==0.1 and S.spellLifestealPct[idx]==0.001)
tw:setUnitLifesteal(unit,a,0,0)
assert(S.attackLifestealPct[idx]==0 and S.spellLifestealPct[idx]==0 and not S.lifestealSources[idx])
-- Any native call on an ineligible hit would fail on these empty bodies.
hub:applyCombatVampAndLifesteal({},idx,nil,{},17,nil,2,3,8,false,0,nil,1,0,5)
local shield = new(tw.OtRegenBarrierModifierBase)
shield.amount, shield.maximumAmount, shield.maxShieldCached = 1,1,1
shield.GetParent = function() return unit end
shield.getDamageDelaySec = function() return 0 end
shield.SetHasCustomTransmitterData = noop
assert(shield:GetModifierIncomingDamageConstant({damage=0.24}) == -0.24)
assert(shield.amount == 0.76 and shield:OnTooltip2()==1)
assert(wire:unpackNumbers(shield:AddCustomTransmitterData()).amount == 0.76)
print("PASS F5 snapshots, Dagon and native item damage, same-frame reuse, sub-point DPS, lifesteal and shields")

dofile("tests/druid_summon.lua")

-- Exercise the emitted death sweep. A same-frame membership cache must
-- notice synchronous spawns and recheck ownership even without a spawn.
local bridge = require("core.unit_roster_bridge")
local searches,world,retired = 0,{},{}
local function child(n,parent)
    local u = body(n)
    u.owner = parent
    u.GetUnitName = function(self) return self.name or "npc_test" end
    u.GetOwnerEntity = function(self) return self.owner end
    u.IsRealHero, u.IsBaseNPC, u.HasAbility, u.HasModifier = no,no,no,no
    u.AddNoDraw,u.AddEffects,u.RemoveEffects,u.SetRenderAlpha = noop,noop,noop,noop
    u.IsNull = function(self) return retired[self] end
    u.ForceKill = function(self) self.killed=true end
    return u
end
local thinkerScans = 0
Entities = {FindAllByClassname=function() thinkerScans=thinkerScans+1 return {} end}
function FindUnitsInRadius() searches=searches+1 return {unpack(world)} end
function UTIL_Remove(ent) retired[ent]=true end
local owner=child(96)
local sameIndex=child(96)
local late=child(94,sameIndex)
local adopted=child(93,owner)
local parent=child(97,owner)
local turret=child(98)
local nested=child(99,parent)
local split=child(100,parent)
turret.name="npc_dota_tinker_turret"
turret.FindAllModifiers=function() return {{IsNull=no,GetName=function() return "turret_owner" end,GetCaster=function() return owner end,GetAbility=noop,Destroy=noop}} end
parent.ForceKill=function(self)
    self.killed=true
    world[#world+1]=split
    bridge:noteWorldSpawn()
end
S.flags2[93]=2^20 -- UnitFlag2.TRIAL_ADOPTED
world={nested,adopted,parent,turret,late}
local dresser = require("units.unit_dresser")
dresser.cleanupUnitAttachments = noop
local ai = require("units.ai.unit_tactical_ai")
ai.invalidateCachedUnitHull = noop
local eventHub = require("units.combat_event_hub").UnitEventHub
eventHub.clearUnit = noop
bridge:purgeOwnedTransientSummons(owner)
assert(searches==2 and retired[parent] and retired[nested] and retired[turret] and retired[split])
assert(not retired[late] and not retired[adopted] and not retired[owner])
late.owner=owner
bridge:purgeOwnedTransientSummons(owner)
assert(searches==2 and retired[late])
frame=frame+1
bridge:purgeOwnedTransientSummons(owner)
assert(searches==3)
local f=require("core.fur_army_guard")
local prev=thinkerScans
f:onOwnerEntityWillBeRemoved(owner)
assert(prev==thinkerScans,"absent Wukong caused a world scan")
print("PASS simultaneous death sweep, split descendants, owner transfer, adopted creeps, turret attribution and empty Fur Army")

local hooks = require("units.combat_event_hub"):getHubStatusServerBridge()
local attacker,dummy,lookups = child(174),child(175),0
dummy.GetTeamNumber = function() return 3 end
dummy.IsHero = yes
attacker.PassivesDisabled = no
attacker.FindAbilityByName = function(self,name)
    lookups = lookups+1
    if name=="bounty_hunter_jinada" then return self.learned end
end
eventHub.isUnitInActiveCombat = yes
local function attack(a) hooks:onAttackLanded({attacker=a,target=dummy}) end
attack(attacker)
assert(lookups==3)
attack(attacker)
assert(lookups==3,"negative lookup must survive another hit")
attacker.learned={IsNull=no,GetLevel=function()return 1 end,IsCooldownReady=no}
ai:notifyUnitAbilitiesChanged(174)
attack(attacker)
assert(lookups==6 and S.attackBridge[174].jinada==attacker.learned)
attack(attacker)
assert(lookups==6)
local other=child(174)
other.PassivesDisabled=no
other.FindAbilityByName=attacker.FindAbilityByName
attack(other)
assert(lookups==9 and S.attackBridge[174].jinada==nil)
print("PASS active kit change, cached absence and same-frame attacker recycling")

local catalog = require("shared.item_base_values_generated").ITEM_BASE_VALUES
local bottle = catalog.item_ot_tw_magic_bottle
assert(bottle.hp_regen_flat+80*bottle.hp_regen_max_pct/100==10.4)
assert(2*catalog.item_ot_boss_armor_verdict.armorPureDmgPct/100==1.44)
assert(balance.combat.derivedStats.hpPerStr==20 and balance.combat.derivedStats.armorPerAgi==5/6)
assert(balance.combat.derivedStats.universalDamage==0.45 and balance.combat.damageEventThreshold==3)
assert(balance.combat.numericRules.innateMeleeBlockPct==0 and balance.combat.numericRules.maximumAttackSpeed==10000 and balance.combat.numericRules.damageCarryCutoff==100)
local config = {}
local function configSetter(_,id,value) config[id]=value end
local flags = {__index=function() return noop end}
local mode = setmetatable({IsNull=no, SetCustomAttributeDerivedStatValue=configSetter,
    SetMaximumAttackSpeed=function(_,speed) config.speed=speed end,
    SetInnateMeleeDamageBlockPercent=function(_,pct) config.block=pct end},flags)
GameRules=setmetatable({OutworldTavern={}},flags)
SetTeamCustomHealthbarColor=noop
gm:ApplyGameRulesAndModeConfig(mode)
assert(config[DOTA_ATTRIBUTE_STRENGTH_HP]==20 and config[DOTA_ATTRIBUTE_AGILITY_ARMOR]==5/6)
assert(config[DOTA_ATTRIBUTE_STRENGTH_HP_REGEN]==0.1 and config[DOTA_ATTRIBUTE_INTELLIGENCE_MANA_REGEN]==0.05 and config[DOTA_ATTRIBUTE_ALL_DAMAGE]==0.45)
assert(config[DOTA_ATTRIBUTE_INTELLIGENCE_MAGIC_RESIST]==nil and config.speed==10000 and config.block==0)
print("PASS generated Bottle and BR009 coefficients, attribute hooks, speed and innate defense settings")

require("items.ot_timewarped_items_e")
local bottleItem={IsNull=no,GetCaster=noop,GetAbilityName=function()return "item_ot_tw_magic_bottle" end}
local bottleModifier=setmetatable({isPrimary=true,GetAbility=function()return bottleItem end},
    {__index=modifier_ot_tw_magic_bottle_passive})
bottleModifier:cacheSpecials()
assert(bottleModifier:GetModifierConstantHealthRegen()+80*bottleModifier:GetModifierHealthRegenPercentage()/100==10.4)
bottleModifier.isPrimary=false
assert(bottleModifier:GetModifierConstantHealthRegen()==0 and bottleModifier:GetModifierHealthRegenPercentage()==0)
local relic=require("shared.legacy_relics")
local armorItem={IsNull=no,IsItem=yes,entindex=function()return 199 end}
S.relicBindings[idx]={wearer=unit,powers={armor_verdict={source=armorItem,values=catalog.item_ot_boss_armor_verdict}}}
unit.IsMuted=no
unit.GetPhysicalArmorValue=function()return 2 end
dummy.AddNewModifier=noop
local proc
local function receive(self,attacker,victim,ability,amount,dtype)
    assert(victim==dummy and ability==armorItem and dtype==DAMAGE_TYPE_PURE)
    proc=amount
    return amount
end
eventHub.dealSafeDamage=receive
function ApplyDamage(packet)
    return receive(nil,packet.attacker,packet.victim,packet.ability,packet.damage,packet.damage_type)
end
hub:fireRelicAttackProcs(unit,dummy,relic.KS_FLAG_ARMOR_VERDICT)
assert(proc==1.44)
-- WIRE-02: packNumbers and packTransmitterNumbers must tag integers beyond exact float32 range [-2^24, 2^24].
local txPacked = wire:packNumbers({exact=16777216, beyond=16777217, maxI32=2147483647, negBeyond=-16777217, frac=0.225})
assert(txPacked.exact == 16777216)
assert(txPacked.beyond == "~#16777217" and txPacked.maxI32 == "~#2147483647" and txPacked.negBeyond == "~#-16777217")
local txUnpacked = wire:unpackNumbers(txPacked)
assert(txUnpacked.beyond == 16777217 and txUnpacked.maxI32 == 2147483647 and txUnpacked.negBeyond == -16777217 and txUnpacked.frac == 0.225)
-- COMBAT-01: Sovereign DR with KEEP_OUT and no active crystal must stay <= 82% across DAG queries.
local prevFindMod = unit.FindModifierByName
local fakeAuth = {IsNull=no, crystalActive=false, getRawAuthorityDrPct=function() return 70 end}
unit.FindModifierByName = function(_, name) return name == "modifier_ot_sovereign_authority" and fakeAuth or nil end
S.drBuffMask[idx] = bit.bor(soa.UNIT_DR_BIT_SOVEREIGN_AUTH, soa.UNIT_DR_BIT_KEEP_OUT)
local keepOutEff = soa:computeDagAdditiveDrPct(unit, soa.UNIT_DR_BIT_KEEP_OUT, 45, 45, true, 82, 2, nil)
assert(70 + keepOutEff <= 82.0001, "Sovereign poison + KEEP_OUT exceeded 82% cap: " .. tostring(70 + keepOutEff))
S.drBuffMask[idx] = 0
unit.FindModifierByName = prevFindMod
-- NEW-01: Blood Ledger carrier table stays synced with global fast-path reference across round reset.
local edb = require("modifiers.ot_encounter_edicts_b")
local eda = require("modifiers.ot_encounter_edicts_a")
edb:resetEncounterEdictRoundState()
assert(_G.__otBloodLedgerCarriers ~= nil and _G.__otBloodLedgerCarriers == eda:getEdictRuntimeState().bloodLedgerCarriers)
-- NEW-02: Alternating attack & spell lifesteal must preserve each other's fractional credits and retire when removed.
local lsTag = {}
tw:setUnitLifesteal(unit, lsTag, 22, 18)
local healStart = unit.hp
unit.hp = 10
unit.maxHp = 50
unit.GetHealth = function(self) return self.hp end
unit.GetMaxHealth = function(self) return self.maxHp end
unit.Heal = function(self, n) self.hp = math.min(self.maxHp, self.hp + n) end
unit.IsAlive = yes
unit.HasModifier = no
unit.IsHero = yes
unit.IsRealHero = yes
unit.IsIllusion = no
local spellAb = {IsNull=no, IsItem=no, GetAbilityName=function() return "lina_dragon_slave" end}
eventHub.canSpawnFX = no
hub:applyCombatVampAndLifesteal(unit, idx, nil, dummy, dummy:entindex(), nil, 2, 3, 3, false, 0, nil, 1, 0, 1)
hub:applyCombatVampAndLifesteal(unit, idx, nil, dummy, dummy:entindex(), nil, 2, 3, 3, true, 0, spellAb, 2, 0, 1)
hub:applyCombatVampAndLifesteal(unit, idx, nil, dummy, dummy:entindex(), nil, 2, 3, 3, false, 0, nil, 1, 0, 1)
hub:applyCombatVampAndLifesteal(unit, idx, nil, dummy, dummy:entindex(), nil, 2, 3, 3, true, 0, spellAb, 2, 0, 1)
assert(unit.hp - 10 == 2, "alternating attack/spell lifesteal should heal exact 2 HP, got " .. tostring(unit.hp - 10))
tw:setUnitLifesteal(unit, lsTag, 0, 0)
local remainingCredits = 0
if S.healCredits[idx] and S.healCredits[idx].effects then
    for _ in pairs(S.healCredits[idx].effects) do remainingCredits = remainingCredits + 1 end
end
assert(remainingCredits == 0, "lifesteal credits must retire when last source is removed")
unit.hp = healStart
print("PASS Bottle properties, BR009 bridge, WIRE-02 transmitter, COMBAT-01 Sovereign DR, NEW-01 Blood Ledger and NEW-02 lifesteal")

-- Runs inside the server side of tests/test_tavern_runtime.lua.
local druid = require("units.abilities.ot_overhaul_druid")
local Oh = require("units.abilities.ot_overhaul_common")
local Tw = require("items.ot_timewarped_common")
local stats = require("core.spirit_bear_stats")
local soa = require("core.unit_state_soa")
local S = soa.UnitStateSoA
local new = require("lualib_bundle").__TS__New
local function equal(a,b)
    assert(math.abs(a-b) < 1e-12, tostring(a).." vs "..tostring(b))
end
local function value(n) return function() return n end end
local yes, no, noop = value(true),value(false),value(nil)
local events, deferred, registered, retired = {}, {}, {}, {}
local function listen(_,u,kind,mod,fn)
    events[u] = events[u] or {}
    events[u][kind] = {mod=mod,fn=fn}
end
local function unlisten(_,u,mod)
    for k,v in pairs(events[u] or {}) do if v.mod == mod then events[u][k] = nil end end
end
local hub = {subscribeSource=listen, unsubscribeMod=unlisten, isUnitInActiveCombat=yes, emitCombatSound=noop}
local bridge = {applyExactPaddedHull=noop, markEnemyGlobalHunterAwake=function(_,i) registered.awake=i end}
local prevHub = Tw.getItemEventHub
local prevFx = Tw.playOneShotFollowFx
Tw.playOneShotFollowFx = noop
local prev = {}
for k,v in pairs({getRosterBridgeLazy=value(bridge),scheduleOverhaulTimer=function(_,dt,fn)
    table.insert(deferred,fn) end, registerTransientOverhaulEntity=function(_,unit) registered.transient=unit end,
    safeRemoveOverhaulUnit=function(_,body) retired[body]=true end}) do
    prev[k]=Oh[k]
    Oh[k]=v
end
Tw.getItemEventHub=value(hub)
local gm = {
    phase="COMBAT", spawningManagedExtraDepth=0, pushSpawnedEnemyUnique=function(_,u) registered.enemy=u end,
    pushCombatExtraUnique=function(_,u) registered.ally=u end,
    damageHub={RegisterUnit=function(_,row) registered.packet=row end},
}
GameRules={OutworldTavern=gm}
FindClearSpaceForUnit=noop
GetGroundPosition=function(pos) return pos end
local data = require("data.overhauls_generated").OVERHAUL_BY_ID_GEN
local function spell(name, rank, caster)
    local a = new(druid[name])
    a.IsNull=no
    a.GetCaster=value(caster)
    a.GetAbilityName=value(name)
    a.GetLevel=value(rank)
    a.IsActivated=yes
    a.EndCooldown=function(self) self.refunded=true end
    a.GetSpecialValueFor=function(_,k)
        local entry=data[name=="ot_lone_druid_spirit_bear" and "lone_druid_guardian_bear" or "lone_druid_spirit_link"]
        local n=entry.vals[k]
        return type(n)=="table" and n[rank] or n
    end
    return a
end
local function carrier(id,team)
    local u = {
        mods={},str=3.6,agi=5.1,int=3.25, hp=2, mana=3, gearHP=50.25, atk=5.25, level=8,
        entindex=value(id), GetUnitName=value("npc_dota_hero_lone_druid"), IsHero=yes, IsIllusion=no,
        IsNull=no, IsAlive=yes, HasMovementCapability=yes, PassivesDisabled=no, HasInventory=no,
        HasScepter=value(team==2),
        GetTeamNumber=value(team), GetLevel=function(self) return self.level end,
        GetPaddedCollisionRadius=value(27), GetHullRadius=value(24), GetAcquisitionRange=value(750),
        GetBaseAttackTime=value(1.7), GetPrimaryAttribute=value(3), GetAttackCapability=value(2),
        GetAbsOrigin=value(Vector(50,50,128)), GetForwardVector=value(Vector(1,0,0)),
        GetStrength=function(self) return self.str end, GetAgility=function(self) return self.agi end,
        GetIntellect=function(self) return self.int end, GetAbilityCount=value(0),
        GetBaseDamageMin=value(1), GetBaseDamageMax=value(1.6), GetAverageTrueAttackDamage=function(self) return self.atk end,
        GetDisplayAttackSpeed=function(self) return 100+self.agi*5 end, Script_GetAttackRange=value(550),
        GetPhysicalArmorValue=function(self) return 2+self.agi*5/6 end,
        Script_GetMagicalArmorValue=function(self) return self.int*0.00125 end,
        GetHealthRegen=function(self) return 1+self.str*0.1 end, GetManaRegen=value(2.4),
        GetBaseMoveSpeed=value(315), GetMoveSpeedModifier=value(315),
        GetStatusResistance=value(0.1),GetEvasion=value(0.2), GetSpellAmplification=value(0.064),
        GetCooldownReduction=value(0.9),GetCastRangeBonus=value(25),FindAllModifiers=value({}),
        GetHealth=function(self) return self.hp end,
        GetMaxHealth=function(self) return 40+self.str*20+self.gearHP end,
        GetMaxMana=function(self) return 15+self.int*12 end,
        HasAbility=function(self,name) return name=="ot_lone_druid_spirit_bear" and self.summon~=nil end,
        FindAbilityByName=function(self,name) if self:HasAbility(name) then return self.summon end end,
        FindModifierByName=function(self,name) return self.mods[name] end,
        HasModifier=function(self,name) return self.mods[name]~=nil end,
        Heal=function(self,a) self.hp=self.hp+a end,
        SetOwner=function(self,owner) self.owner=owner end,
        SetOriginalModel=noop,SetModel=function(self,name) self.model=name end,
        SetBaseStrength=function(self,n) self.str=n end,SetBaseAgility=function(self,n) self.agi=n end,
        SetBaseIntellect=function(self,n) self.int=n end, SetRespawnsDisabled=noop,SetAbilityPoints=noop,
        SetBaseAttackTime=function(self,n) self.bat=n end,SetAttackCapability=function(self,n) self.attackType=n end,
        SetPrimaryAttribute=noop,SetBaseDamageMin=noop,SetBaseDamageMax=noop,SetBaseMagicalResistanceValue=noop,
        CalculateStatBonus=noop,Interrupt=noop,SetIdleAcquire=noop,SetAcquisitionRange=noop,SetForwardVector=noop,
        SetHealth=function(self,n) self.hp=n end,SetMana=function(self,n) self.mana=n end,
    }
    function u:AddNewModifier(owner,ability,name,params)
        local m=setmetatable({IsNull=no,GetParent=value(self),GetCaster=value(owner),GetAbility=value(ability),
            SetHasCustomTransmitterData=noop,SendBuffRefreshToClients=noop,duration=params.duration},{__index=_G[name]})
        self.mods[name]=m
        if m.OnCreated then m:OnCreated(params) end
        return m
    end
    return u
end
local nextID, currentBody = 4100
CreateUnitByName=function(name,pos,_,player,owner,team)
    assert(not player and not owner and gm.spawningManagedExtraDepth==1)
    assert(name=="npc_dota_hero_lone_druid")
    nextID=nextID+1
    currentBody=carrier(nextID,team)
    currentBody.gearHP=0
    currentBody.GetSpellAmplification=value(0)
    return currentBody
end
local expectedHp={48.675,73.0125,97.35,121.6875}
for rank,pct in ipairs({30,45,60,75}) do
    local team=rank%2==1 and 2 or 3
    local owner=carrier(4010+rank,team)
    owner.summon=spell("ot_lone_druid_spirit_bear",rank,owner)
    local link=spell("ot_lone_druid_spirit_link",1,owner)
    owner:AddNewModifier(owner,link,link:GetIntrinsicModifierName(),{})
    local idx=owner:entindex()
    S.attrSpellAmpFrac[idx]=team==2 and 0.064 or 0
    S.attackLifestealPct[idx]=7.5
    stats:commitSpiritBearBuild(owner)
    -- Temporary changes after deployment must not transfer to the clone.
    owner.str=99
    owner.atk=999
    owner.gearHP=500
    owner.summon:OnSpellStart()
    local b=currentBody
    assert(not owner.summon.refunded and gm.spawningManagedExtraDepth==0)
    assert(S.spiritBears[idx].body==b and registered.transient==b and b.owner==owner)
    assert(b.attackType==2 and b.bat==1.7 and b.model:find("bear"))
    assert(registered.packet.unit==b and registered.packet.clampOneHp==false)
    if team==2 then assert(registered.ally==b) else assert(registered.enemy==b and registered.awake==b:entindex()) end
    assert(S.attrItemPotencyFrac[b:entindex()]==0 and S.scalingStr[b:entindex()]==0)
    assert((b.mods.modifier_item_ultimate_scepter_consumed~=nil)==(team==2))
    local m=b.mods.modifier_ot_oh_spirit_bear
    local mod=b.mods.modifier_ot_squad_stats
    assert(m.duration==8+4*rank and m:OnTooltip()==pct and m:GetModifierPercentageManacostStacking()==100)
    assert(m.inherited.hp==expectedHp[rank])
    equal(m.inherited.str,3.6*pct/100)
    equal(m.inherited.attack,5.25*pct/100)
    equal(mod:GetModifierSpellAmplify_Percentage(),6.4*pct/100)
    equal(b:GetMaxHealth()+mod:GetModifierHealthBonus(),m.inherited.hp)
    equal(b:GetMaxMana()+mod:GetModifierManaBonus(),m.inherited.mana)
    equal(b:GetPhysicalArmorValue()+mod:GetModifierPhysicalArmorBonus(),m.inherited.armor)
    equal(S.attackLifestealPct[b:entindex()],7.5*pct/100)
    owner.summon:OnSpellStart()
    assert(currentBody==b,"recast created two bears")
    assert(events[owner].ON_ABILITY_FULLY_CAST and events[b].ON_ABILITY_FULLY_CAST)
    local target=carrier(500,team==2 and 3 or 2)
    b.hp,owner.hp=1,1
    for _,att in ipairs({owner,b}) do
        local sub=events[att].ON_ATTACK_LANDED
        for i=1,5 do sub.fn(sub.mod,{attacker=att,target=target,damage=0.8}) end
    end
    assert(b.hp==2 and owner.hp==2,"link duplicated a heal or dropped a remainder")
    if rank==1 then
        owner.summon=nil
        stats:commitSpiritBearBuild(owner)
        assert(not S.spiritBearBuilds[idx])
    else
        m:OnDestroy()
    end
    assert(not S.spiritBears[idx] and not next(events[b]) and not next(events[owner]))
    assert(#deferred==1)
    table.remove(deferred,1)()
    assert(retired[b])
end
for k,v in pairs(prev) do Oh[k]=v end
Tw.getItemEventHub=prevHub
Tw.playOneShotFollowFx=prevFx
print("PASS Spirit Bear four ranks, deployment stats, mirrored listener lifetime, owner loss, cross-heals and both teams")

-- Shared between the server and client modifier VMs. The board has no combat units.
modifier_lotus_traveler = class({})

function modifier_lotus_traveler:IsHidden() return true end
function modifier_lotus_traveler:IsPurgable() return false end
function modifier_lotus_traveler:RemoveOnDeath() return false end

local states = {
    [MODIFIER_STATE_INVULNERABLE] = true,
    [MODIFIER_STATE_DISARMED] = true,
    [MODIFIER_STATE_NO_HEALTH_BAR] = true,
    [MODIFIER_STATE_NO_UNIT_COLLISION] = true,
}
function modifier_lotus_traveler:CheckState() return states end

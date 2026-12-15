-- Loaded only in the logger's private copy of Valve's local Hero Demo.
-- The dashboard can display many couriers before the player starts one demo.
do
    local activate = Activate
    function Activate()
        activate()
        local listener
        listener = ListenToGameEvent("npc_spawned", function(event)
            local unit = EntIndexToHScript(event.entindex)
            if not unit or unit:GetUnitName() ~= "npc_dota_courier" then return end
            -- Let Hero Demo finish equipping its local courier. No recurring think.
            unit:SetContextThink("ArcadeCourier", function()
                if not listener or unit:IsNull() or unit:GetPlayerOwnerID() ~= 0 then return end
                print("[ArcadeCourier @SESSION@] " .. unit:GetModelName())
                StopListeningToGameEvent(listener)
                listener = nil
            end, 0.35)
        end, nil)
    end
end

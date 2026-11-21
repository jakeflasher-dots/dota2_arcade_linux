-- Optional Hyprland Lua window rules for Dota 2 Workshop Tools (matches ~/.config/hypr/lua/window_rules.lua style)
-- Append or require from ~/.config/hypr/lua/window_rules.lua if desired:

hl.window_rule({
    name             = "d2wt-editor",
    match            = { class = "^(steam_app_570)$" },
    immediate        = false,
    no_anim          = true,
    no_blur          = true,
    no_shadow        = true,
    opaque           = true,
    render_unfocused = true,
})

hl.window_rule({
    name   = "d2wt-popups-float",
    match  = {
        class = "^(steam_app_570)$",
        title = "^(.*Workshop Tools.*|Open|Save.*|Select.*|Confirm.*|Warning|Error|Compile.*|Build.*|Preferences.*)$",
    },
    float  = true,
    center = true,
})

hl.window_rule({
    name     = "d2wt-transients",
    match    = { class = "^(steam_app_570)$", title = "^$", float = true },
    no_focus = true,
})

hl.window_rule({
    name   = "d2wt-launcher",
    match  = { class = "^(dota2-workshop-tools|dota2-tools)$" },
    float  = true,
    size   = "1100 760",
    center = true,
})

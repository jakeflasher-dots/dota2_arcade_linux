-- lkv_store.lua — Localhost KV persistence module for Outworld Tavern SANDBOX run records (`save_data/lkv/`).
-- SPDX-License-Identifier: MIT

local Store = {
    UNLOCK_ALL = true,
    cache = {},
    enabled = false,
    token = nil,
    terrain_skin = nil,
    ack_path = nil,
}

local LKV_FRAME_HEX_CHARS = 768
local LKV_MAX_RAW_BYTES = 65536
local LKV_ACK_PATH = "scripts/lkv/ot_lkv_ack.kv"

local crc32_bit_table
local crc32_pure_table

local function emit_out(msg)
    local fn = rawget(_G, "print_Engine") or print
    return fn(msg)
end

-- Register fallback LKV ConVar when running without a session.kv token:
if Convars and type(Convars.RegisterConvar) == "function" then
    pcall(function()
        Convars:RegisterConvar("arcade_unlock_all", "1", "1 = Unlock All from start, 0 = Normal Progression", 0)
    end)
end

local function bxor32(a, b)
    local res, p = 0, 1
    while a > 0 or b > 0 do
        local ab = a % 2
        local bb = b % 2
        if ab ~= bb then res = res + p end
        a = (a - ab) / 2
        b = (b - bb) / 2
        p = p * 2
    end
    return res
end

local function crc32_hex(str)
    local b = rawget(_G, "bit")
    if b and b.bxor and b.rshift and b.band and b.bnot then
        if not crc32_bit_table then
            crc32_bit_table = {}
            for i = 0, 255 do
                local c = i
                for _ = 1, 8 do
                    if b.band(c, 1) ~= 0 then
                        c = b.bxor(b.rshift(c, 1), 0xEDB88320)
                    else
                        c = b.rshift(c, 1)
                    end
                end
                crc32_bit_table[i] = c
            end
        end
        local crc = -1
        for i = 1, #str do
            local idx = b.band(b.bxor(crc, str:byte(i)), 255)
            crc = b.bxor(b.rshift(crc, 8), crc32_bit_table[idx])
        end
        crc = b.bnot(crc)
        if crc < 0 then crc = crc + 4294967296 end
        return string.format("%08x", crc)
    end
    if not crc32_pure_table then
        crc32_pure_table = {}
        for i = 0, 255 do
            local c = i
            for _ = 1, 8 do
                local lsb = c % 2
                c = (c - lsb) / 2
                if lsb == 1 then c = bxor32(c, 3988292384) end
            end
            crc32_pure_table[i] = c
        end
    end
    local crc = 4294967295
    for i = 1, #str do
        local low = crc % 256
        local idx = bxor32(low, str:byte(i))
        crc = bxor32((crc - low) / 256, crc32_pure_table[idx])
    end
    crc = 4294967295 - crc
    return string.format("%08x", crc)
end

local function parse_nonneg_int(v)
    if type(v) == "number" then
        if v >= 0 and v == math.floor(v) and v < 9007199254740992 then
            return v
        end
        return nil
    end
    if type(v) == "string" and v:match("^%d+$") then
        local n = tonumber(v)
        if n and n >= 0 and n == math.floor(n) and n < 9007199254740992 then
            return n
        end
    end
    return nil
end

local function read_ack_table()
    if type(LoadKeyValues) ~= "function" then return nil end
    local path = Store.ack_path or LKV_ACK_PATH
    local ok, ack = pcall(LoadKeyValues, path)
    if not ok or type(ack) ~= "table" then return nil end
    if tostring(ack.ack_version) ~= "2" or type(ack.slots) ~= "table" then return nil end
    return ack.slots
end

local function generate_session_gen()
    local counter = (rawget(_G, "__otLkvGenCounter") or 0) + 1
    rawset(_G, "__otLkvGenCounter", counter)

    local max_gen = 0
    local used_gens = {}
    local ack_slots = read_ack_table()
    if ack_slots then
        for _, entry in pairs(ack_slots) do
            if type(entry) == "table" then
                local cg = parse_nonneg_int(entry.commit_gen) or parse_nonneg_int(entry.seq) or 0
                if cg > max_gen then max_gen = cg end
                if entry.session_gen ~= nil then
                    used_gens[tostring(entry.session_gen)] = true
                end
            end
        end
    end

    local parts = { tostring({}), tostring(counter), tostring(Store.token or "") }
    local function add_call(fn, ...)
        if type(fn) == "function" then
            local ok, res = pcall(fn, ...)
            if ok and res ~= nil then parts[#parts + 1] = tostring(res) end
        end
    end
    add_call(rawget(_G, "GetSystemDate"))
    add_call(rawget(_G, "GetSystemTime"))
    add_call(rawget(_G, "Time"))
    add_call(rawget(_G, "RandomInt"), 0, 2147483647)
    if type(os) == "table" then
        add_call(os.time)
        add_call(os.clock)
    end
    local seed_text = table.concat(parts, "|")
    local base = max_gen + 1
    local candidate = "g" .. tostring(base) .. "_" .. crc32_hex(seed_text)
    while used_gens[candidate] do
        base = base + 1
        candidate = "g" .. tostring(base) .. "_" .. crc32_hex(seed_text .. "|" .. tostring(base))
    end
    return candidate
end

-- Script reloads share the same relay token, session generation and sequence space.
-- A complete server VM restart creates a fresh _G and establishes a new session_gen.
local function session()
    local state = rawget(_G, "__otLkvSession")
    if not state or state.token ~= Store.token or type(state.session_gen) ~= "string" then
        state = {
            token = Store.token,
            session_gen = generate_session_gen(),
            seq = 0,
            snapshots = {},
            slot_meta = {},
        }
        rawset(_G, "__otLkvSession", state)
    end
    return state
end

function Store.init()
    local ok, sess = pcall(LoadKeyValues, "scripts/lkv/session.kv")
    if ok and type(sess) == "table" and type(sess.token) == "string" and #sess.token == 32 then
        Store.enabled = true
        Store.token = sess.token
        Store.terrain_skin = sess.terrain_skin
        Store.ack_path = (type(sess.ack_file) == "string" and sess.ack_file ~= "") and sess.ack_file or LKV_ACK_PATH
        if sess.unlocked_all ~= nil then
            Store.UNLOCK_ALL = tostring(sess.unlocked_all) ~= "0"
        end
        session()
    else
        Store.enabled = false
        Store.token = nil
        Store.terrain_skin = nil
        Store.ack_path = LKV_ACK_PATH
        if Convars and type(Convars.GetInt) == "function" then
            local cv_ok, cv_val = pcall(function() return Convars:GetInt("arcade_unlock_all") end)
            if cv_ok and cv_val ~= nil then
                Store.UNLOCK_ALL = (cv_val ~= 0)
            end
        end
    end
    return Store.enabled
end

function Store.is_unlock_all()
    return Store.UNLOCK_ALL
end

local function decimal(text)
    local mantissa = text:match("^([+-]?[%d%.]+)[eE][+-]?%d+$")
    mantissa = mantissa or text
    if not mantissa:match("^[+-]?%d+%.?%d*$") and not mantissa:match("^[+-]?%.%d+$") then return nil end
    local n = tonumber(text)
    if not n or n ~= n or math.abs(n) == math.huge or (n == 0 and mantissa:find("[1-9]")) then return nil end
    return n
end

local function raw_kv_value(v)
    if type(v) == "string" then
        return v
    elseif type(v) == "number" then
        if v ~= v or math.abs(v) == math.huge then return nil end
        if v == 0 then v = 0 end
        if v == math.floor(v) and v >= -2147483648 and v <= 2147483647 then
            return string.format("%.0f", v)
        end
        return tostring(v)
    end
    return nil
end

local function validate_meta(meta, slot, count, raw_encoded, top_count)
    if type(meta) ~= "table" then return false, "invalid __ot_meta__" end
    if tostring(meta.version) ~= "2" then return false, "unsupported __ot_meta__ version" end
    if meta.slot == nil or tostring(meta.slot) ~= slot then return false, "mismatched __ot_meta__ slot" end
    local sgen = meta.session_gen ~= nil and tostring(meta.session_gen) or ""
    if sgen == "" or #sgen > 32 or not sgen:match("^[%w_%-]+$") then
        return false, "invalid __ot_meta__ session_gen"
    end
    local seq = parse_nonneg_int(meta.seq)
    if seq == nil or seq < 1 then return false, "invalid __ot_meta__ seq" end
    local meta_count = parse_nonneg_int(meta.entry_count)
    if meta_count == nil or meta_count ~= count or (top_count ~= nil and meta_count ~= top_count) then
        return false, "mismatched __ot_meta__ entry_count"
    end
    local meta_bytes = parse_nonneg_int(meta.expected_raw_bytes)
    if meta_bytes == nil or meta_bytes ~= #raw_encoded then
        return false, "mismatched __ot_meta__ expected_raw_bytes"
    end
    local computed_crc = crc32_hex(raw_encoded)
    if meta.crc32 == nil then return false, "missing __ot_meta__ crc32" end
    if meta.crc32_tag ~= nil then
        if type(meta.crc32_tag) ~= "string" or meta.crc32_tag ~= ("~s:" .. computed_crc) then
            return false, "mismatched __ot_meta__ crc32_tag"
        end
    end
    if type(meta.crc32) == "string" then
        if #meta.crc32 ~= 8 or not meta.crc32:match("^[0-9a-f]+$") or meta.crc32 ~= computed_crc then
            return false, "mismatched __ot_meta__ crc32"
        end
    elseif type(meta.crc32) == "number" then
        -- Native LoadKeyValues may coerce all-digit or XeY hex strings into numbers.
        local expected_num = tonumber(computed_crc)
        if expected_num == nil or meta.crc32 ~= expected_num then
            return false, "mismatched __ot_meta__ crc32"
        end
    else
        return false, "invalid __ot_meta__ crc32"
    end
    return true
end

local function read_snapshot(slot)
    if type(slot) ~= "string" or not slot:match("^[%w_]+$") then return nil, "invalid slot name" end
    if slot == "session" or slot == "ot_lkv_ack" then return nil, "reserved slot name" end
    local ack_slots = read_ack_table()
    local ack_entry = ack_slots and ack_slots[slot] or nil
    if type(ack_entry) == "table" and tostring(ack_entry.status) == "corrupt" then
        return nil, "corrupted snapshot on disk"
    end
    local ok, kv = pcall(LoadKeyValues, "scripts/lkv/" .. slot .. ".kv")
    if not ok then return nil, "could not read KeyValues" end
    if kv == nil or (type(kv) == "table" and next(kv) == nil) then
        if type(ack_entry) == "table" and tostring(ack_entry.status) == "committed" then
            return nil, "expected committed snapshot is unreadable or empty"
        end
        return {}
    end
    if type(kv) ~= "table" or (kv.slot ~= nil and tostring(kv.slot) ~= slot) then
        return nil, "invalid snapshot envelope"
    end
    local kv_data = kv.data
    if kv_data == nil then
        if slot ~= "ot_bookmarks"
            and parse_nonneg_int(kv.entry_count) == 0
            and type(kv.__ot_meta__) == "table"
            and parse_nonneg_int(kv.__ot_meta__.entry_count) == 0
            and parse_nonneg_int(kv.__ot_meta__.expected_raw_bytes) == 0
        then
            kv_data = {}
        else
            return nil, "invalid snapshot envelope"
        end
    elseif type(kv_data) ~= "table" then
        return nil, "invalid snapshot envelope"
    end

    local decoded, raw_entries, count = {}, {}, 0
    for k, v in pairs(kv_data) do
        if type(k) ~= "string" or not k:match("^[%w_./-]+$") then return nil, "invalid key" end
        local value
        if type(v) == "string" and v:sub(1, 3) == "~n:" then
            value = decimal(v:sub(4))
        elseif type(v) == "string" and v:sub(1, 3) == "~s:" then
            value = v:sub(4)
        elseif type(v) == "string" or type(v) == "number" then
            -- Untagged values retain the v1 interpretation.
            value = tonumber(v) or v
        end
        if value == nil or (type(value) == "number" and (value ~= value or math.abs(value) == math.huge)) then
            return nil, "invalid value for " .. k
        end
        local raw_v = raw_kv_value(v)
        if not raw_v then return nil, "invalid raw value for " .. k end
        decoded[k] = value
        count = count + 1
        raw_entries[count] = k .. "\31" .. raw_v
    end
    if slot == "ot_bookmarks" and count == 0 then
        return nil, "empty bookmark snapshot"
    end
    local top_count
    if kv.entry_count ~= nil then
        top_count = parse_nonneg_int(kv.entry_count)
        if top_count == nil or top_count ~= count then
            return nil, "incomplete snapshot"
        end
    end
    if kv.__ot_meta__ ~= nil then
        table.sort(raw_entries)
        local raw_encoded = table.concat(raw_entries, "\30")
        local meta_ok, meta_err = validate_meta(kv.__ot_meta__, slot, count, raw_encoded, top_count)
        if not meta_ok then return nil, meta_err end
    elseif type(ack_entry) == "table" and tostring(ack_entry.version) == "2" then
        return nil, "missing __ot_meta__ for v2 committed snapshot"
    end
    return decoded
end

local function copy_flat(values)
    local result = {}
    for k, v in pairs(values) do result[k] = v end
    return result
end

local function ack_failure_reason(ack, session_gen, queued_seq)
    if type(ack) ~= "table" then return nil end
    if tostring(ack.status) == "corrupt" then
        return "corrupted snapshot on disk"
    end
    if queued_seq > 0 then
        if ack.failed_session_gen ~= nil
            and tostring(ack.failed_session_gen) == session_gen
            and parse_nonneg_int(ack.failed_seq) == queued_seq
        then
            return (ack.failed_reason ~= nil and tostring(ack.failed_reason))
                or (ack.reason ~= nil and tostring(ack.reason))
                or "commit rejected"
        end
        if tostring(ack.status) == "failed"
            and ack.session_gen ~= nil
            and tostring(ack.session_gen) == session_gen
            and parse_nonneg_int(ack.seq) == queued_seq
        then
            return (ack.failed_reason ~= nil and tostring(ack.failed_reason))
                or (ack.reason ~= nil and tostring(ack.reason))
                or "commit rejected"
        end
    end
    return nil
end

-- Bookmark callers must abort on malformed input. In particular, a broken
-- Forge field must never masquerade as an equipment-only legacy record.
function Store.snapshot(slot)
    local state = session()
    local persisted = state.snapshots[slot]
    if persisted then
        local meta = state.slot_meta[slot]
        if Store.enabled and Store.token and meta and (meta.queued_seq or 0) > 0 then
            local ack_slots = read_ack_table()
            local ack = ack_slots and ack_slots[slot] or nil
            if ack_failure_reason(ack, meta.session_gen or state.session_gen, meta.queued_seq) ~= nil then
                -- Do not mask a failed save with a stale uncommitted in-memory copy.
                state.snapshots[slot] = nil
                persisted = nil
            end
        end
        if persisted then return copy_flat(persisted) end
    end
    local decoded, err = read_snapshot(slot)
    if not decoded then emit_out("[LKV] rejected " .. tostring(slot) .. " - " .. err) end
    return decoded
end

function Store.load(slot, defaults)
    local merged = Store.snapshot(slot)
    if not merged then
        -- A damaged records file gets an in-memory view only. Keep the
        -- original file untouched until the user can recover it.
        Store.cache[slot] = nil
        return defaults or {}
    end
    for k, v in pairs(defaults or {}) do
        if merged[k] == nil then merged[k] = v end
    end
    Store.cache[slot] = merged
    return merged
end

local function to_hex(str)
    local parts = {}
    for i = 1, #str do
        parts[i] = string.format("%02x", str:byte(i))
    end
    return table.concat(parts)
end

local function encode_flat_kv(tbl)
    local entries = {}
    for k, v in pairs(tbl) do
        if type(k) ~= "string" or not k:match("^[%w_./-]+$") then return nil, 0 end
        local payload
        if type(v) == "number" then
            if v ~= v or math.abs(v) == math.huge then return nil, 0 end
            if v == 0 then v = 0 end
            if v ~= math.floor(v) or v < -2147483648 or v > 2147483647 then
                payload = "~n:" .. string.format("%.17g", v)
            else
                payload = string.format("%.0f", v)
            end
        elseif type(v) == "string" then
            -- Guard numeric-looking strings, empty strings and literal tags
            -- against native KeyValues type inference.
            if v:find('[%z\r\n\30\31"\\]') then return nil, 0 end
            payload = "~s:" .. v
        elseif type(v) == "boolean" then
            payload = tostring(v)
        else
            return nil, 0
        end
        entries[#entries + 1] = k .. "\31" .. payload
    end
    table.sort(entries)
    return table.concat(entries, "\30"), #entries
end

-- Return "queued" only after a complete v2 frame sequence was emitted.
-- The local relay commits asynchronously and acknowledges via ot_lkv_ack.kv.
function Store.save_snapshot(slot, snapshot)
    if type(slot) ~= "string" or not slot:match("^[%w_]+$") or #slot > 64 or slot == "session" or slot == "ot_lkv_ack" or type(snapshot) ~= "table" then
        return "invalid"
    end
    local encoded, entry_count = encode_flat_kv(snapshot)
    if not encoded or #encoded > LKV_MAX_RAW_BYTES or (slot == "ot_bookmarks" and entry_count == 0) then
        return "invalid"
    end
    local state = session()
    if Store.enabled and Store.token then
        local expected_raw_bytes = #encoded
        local crc_hex = crc32_hex(encoded)
        local wire = to_hex(encoded)
        state.seq = state.seq + 1
        local seq = state.seq
        local frames = math.max(1, math.ceil(#wire / LKV_FRAME_HEX_CHARS))
        for i = 1, frames do
            local chunk = wire:sub((i - 1) * LKV_FRAME_HEX_CHARS + 1, i * LKV_FRAME_HEX_CHARS)
            local line = string.format(
                "[LKV_SAVE] %s v2 %s %d %s %d %d %s %d %d %s",
                Store.token,
                state.session_gen,
                seq,
                slot,
                expected_raw_bytes,
                entry_count,
                crc_hex,
                i,
                frames,
                chunk
            )
            local sent = pcall(emit_out, line)
            if not sent then return "invalid" end
        end
        state.slot_meta[slot] = { queued_seq = seq, session_gen = state.session_gen }
    end
    -- Store.cache is also the live run-record table. Ongoing changes to
    -- that table must not mutate the last successfully queued snapshot.
    state.snapshots[slot] = copy_flat(snapshot)
    Store.cache[slot] = snapshot
    return Store.enabled and Store.token and "queued" or "memory"
end

function Store.save(slot)
    return Store.save_snapshot(slot, Store.cache[slot]) == "queued"
end

function Store.status(slot)
    local state = session()
    if type(slot) ~= "string" or not slot:match("^[%w_]+$") or slot == "session" or slot == "ot_lkv_ack" then
        return {
            state = "failed",
            queuedSeq = 0,
            committedSeq = 0,
            commitGen = 0,
            sessionGen = state.session_gen,
            error = "invalid slot name",
        }
    end
    local meta = state.slot_meta[slot]
    local queued_seq = meta and meta.queued_seq or 0
    if not (Store.enabled and Store.token) then
        return {
            state = "memory",
            queuedSeq = queued_seq,
            committedSeq = 0,
            commitGen = 0,
            sessionGen = state.session_gen,
        }
    end
    local ack_slots = read_ack_table()
    local ack = ack_slots and ack_slots[slot] or nil
    local ack_status = type(ack) == "table" and ack.status ~= nil and tostring(ack.status) or ""
    if ack_status == "corrupt" then
        return {
            state = "failed",
            queuedSeq = queued_seq,
            committedSeq = 0,
            commitGen = 0,
            sessionGen = state.session_gen,
            error = "corrupted snapshot on disk",
        }
    end
    local ack_gen = type(ack) == "table" and ack.session_gen ~= nil and tostring(ack.session_gen) or nil
    local ack_seq = type(ack) == "table" and (parse_nonneg_int(ack.seq) or 0) or 0
    local ack_commit_gen = type(ack) == "table" and (parse_nonneg_int(ack.commit_gen) or 0) or 0
    local is_committed_ack = ack_status == "committed"
    local same_gen_committed = (is_committed_ack and ack_gen == state.session_gen) and ack_seq or 0

    if queued_seq > 0 then
        if is_committed_ack and ack_gen == state.session_gen and ack_seq >= queued_seq then
            return {
                state = "committed",
                queuedSeq = queued_seq,
                committedSeq = ack_seq,
                commitGen = ack_commit_gen,
                sessionGen = state.session_gen,
                committedSessionGen = ack_gen,
            }
        end
        local fail_reason = ack_failure_reason(ack, meta and meta.session_gen or state.session_gen, queued_seq)
        if fail_reason ~= nil then
            return {
                state = "failed",
                queuedSeq = queued_seq,
                committedSeq = same_gen_committed,
                commitGen = ack_commit_gen,
                sessionGen = state.session_gen,
                committedSessionGen = is_committed_ack and ack_gen or nil,
                error = fail_reason,
            }
        end
        return {
            state = "queued",
            queuedSeq = queued_seq,
            committedSeq = same_gen_committed,
            commitGen = ack_commit_gen,
            sessionGen = state.session_gen,
            committedSessionGen = is_committed_ack and ack_gen or nil,
        }
    end

    if is_committed_ack then
        return {
            state = "committed",
            queuedSeq = 0,
            committedSeq = ack_seq,
            commitGen = ack_commit_gen,
            sessionGen = state.session_gen,
            committedSessionGen = ack_gen,
        }
    end

    if ack_status == "failed" then
        return {
            state = "failed",
            queuedSeq = 0,
            committedSeq = 0,
            commitGen = 0,
            sessionGen = state.session_gen,
            error = (type(ack) == "table" and ack.failed_reason ~= nil and tostring(ack.failed_reason))
                or (type(ack) == "table" and ack.reason ~= nil and tostring(ack.reason))
                or "commit rejected",
        }
    end

    return {
        state = "memory",
        queuedSeq = 0,
        committedSeq = 0,
        commitGen = 0,
        sessionGen = state.session_gen,
    }
end

return Store

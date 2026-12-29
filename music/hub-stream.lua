-- Loaded by Hub into mpv (`load-script`). Hub asks stream addresses ahead and sends them here, so songs open at once
-- instead of waiting 2 to 9 s for yt-dlp. `path` stays the page address, which is how Hub knows songs.
local ready = {}
local order = {}
local MAX_ENTRIES = 8

local function quoted(text)
  return '%' .. #text .. '%' .. text
end

local function is_valid(entry, now)
  if not entry then return false end
  local expires = tonumber(entry.address:match('[?&]expire=(%d+)'))
  -- Ten minutes of margin: a dropped connection reopens the same address while the song plays.
  return expires ~= nil and expires - now >= 600
end

local function remove_from_order(page)
  for i = #order, 1, -1 do
    if order[i] == page then table.remove(order, i) end
  end
end

local function prune(now)
  local keep = {}
  for _, page in ipairs(order) do
    if is_valid(ready[page], now) then
      keep[#keep + 1] = page
    else
      ready[page] = nil
    end
  end
  order = keep
end

mp.register_script_message('hub-stream', function(page, address, artist, pinned)
  local now = os.time()
  prune(now)
  local is_pinned = pinned == 'next'
  if is_pinned then
    for _, entry in pairs(ready) do
      entry.pinned = false
    end
  end
  ready[page] = { address = address, artist = artist or '', pinned = is_pinned }
  remove_from_order(page)
  order[#order + 1] = page
  while #order > MAX_ENTRIES do
    local evicted = false
    for i = 1, #order do
      local candidate = order[i]
      if not ready[candidate].pinned and candidate ~= page then
        table.remove(order, i)
        ready[candidate] = nil
        evicted = true
        break
      end
    end
    if not evicted then break end
  end
end)

-- Before mpv's own ytdl_hook (priority 10): without a usable address it runs as usual.
mp.add_hook('on_load', 5, function()
  local path = mp.get_property('path')
  local entry = ready[path]
  if not entry then return end
  if not is_valid(entry, os.time()) then
    ready[path] = nil
    remove_from_order(path)
    return
  end
  -- The artist travels as a tag when known: ytdl_hook sets it otherwise, and playerctl shows it.
  local tags = entry.artist ~= '' and ('!global_tags,artist=' .. quoted(entry.artist) .. ';') or ''
  mp.set_property('stream-open-filename', 'edl://!no_clip;!no_chapters;' .. tags .. quoted(entry.address))
end)

mp.set_property_bool('user-data/hub-stream', true)
mp.set_property_number('user-data/hub-stream-version', 2)

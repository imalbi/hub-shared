-- Loaded by Hub into mpv (`load-script`). Hub asks the next song's stream address ahead and sends it here, so the song
-- opens at once instead of waiting 2 to 9 s for yt-dlp. `path` stays the page address, which is how Hub knows songs.
local ready = {}

local function quoted(text)
  return '%' .. #text .. '%' .. text
end

mp.register_script_message('hub-stream', function(page, address, artist)
  ready = { page = page, address = address, artist = artist }
end)

-- Before mpv's own ytdl_hook (priority 10): without a usable address it runs as usual.
mp.add_hook('on_load', 5, function()
  if ready.page ~= mp.get_property('path') then return end
  local expires = tonumber(ready.address:match('[?&]expire=(%d+)'))
  -- Ten minutes of margin: a dropped connection reopens the same address while the song plays.
  if not expires or expires - os.time() < 600 then return end
  -- The artist travels as a tag: ytdl_hook sets it otherwise, and playerctl shows it.
  mp.set_property(
    'stream-open-filename',
    'edl://!no_clip;!no_chapters;!global_tags,artist=' .. quoted(ready.artist) .. ';' .. quoted(ready.address)
  )
end)

mp.set_property_bool('user-data/hub-stream', true)

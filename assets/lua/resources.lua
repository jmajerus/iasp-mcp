--[[
resources.lua: load the files that a document's images and metadata name. (For HTML only the metadata:
src/embed-resources.ts puts the images into the finished page.)

Pandoc's writers open whatever path they find in the document. This filter runs last and reads those files
itself, under the same rule as includes (iasp/paths.lua). An image goes into Pandoc's media bag under a new
name, so the writer has no path to open; one that may not be read is replaced by its description.
]]

local script_dir = (PANDOC_SCRIPT_FILE and pandoc.path.directory(PANDOC_SCRIPT_FILE)) or "."
package.path = package.path .. ";" .. script_dir .. "/?.lua"
local paths = require("iasp.paths")

local IS_EPUB = FORMAT:match("^epub") ~= nil
local loaded = {}
local count = 0

local function is_web(target)
  return target:lower():match("^https?://") ~= nil
end

local function is_data(target)
  return target:lower():match("^data:") ~= nil
end

local function warn(what, target)
  local reason = is_web(target) and "not public web media" or paths.NOT_ALLOWED
  io.stderr:write("[resources] left out " .. what .. " " .. target .. ": " .. reason .. "\n")
end

-- A web image, sound or video, as { type, contents }: assets/fetch-media.mjs takes them from public addresses only.
local function fetch(url)
  local node = os.getenv("IASP_NODE")
  if not node then
    return nil
  end
  local script = pandoc.path.join({ script_dir, "..", "fetch-media.mjs" })
  local ok, output = pcall(pandoc.pipe, node, { script }, (url:gsub("&amp;", "&")))
  if not ok then
    return nil
  end
  return output:match("^([^\n]+)\n(.*)$")
end

local EXTENSIONS = { ["image/jpeg"] = ".jpg", ["image/svg+xml"] = ".svg", ["audio/mpeg"] = ".mp3" }

local function read(target)
  local real = target ~= "" and paths.allowed(paths.resolve(target))
  local fh = real and io.open(real, "rb")
  if not fh then
    return nil
  end
  local contents = fh:read("a")
  fh:close()
  return contents, real
end

-- The media bag's name for a file, or nil when it may not be read.
local function load(target)
  if loaded[target] == nil and is_web(target) then
    local mime, contents = fetch(target)
    if mime then
      count = count + 1
      loaded[target] = "iasp-media-" .. count .. (EXTENSIONS[mime] or "." .. mime:match("/([%w]+)"))
      pandoc.mediabag.insert(loaded[target], mime, contents)
    else
      loaded[target] = false
    end
  elseif loaded[target] == nil then
    local decoded = target:gsub("%%(%x%x)", function(hex) return string.char(tonumber(hex, 16)) end)
    local contents, real = read(target)
    if not contents then
      contents, real = read(decoded)
    end
    if not contents then
      contents, real = read((decoded:gsub("[?#].*$", "")))
    end
    if contents then
      count = count + 1
      local _, extension = pandoc.path.split_extension(real)
      loaded[target] = "iasp-media-" .. count .. extension:lower()
      pandoc.mediabag.insert(loaded[target], nil, contents)
    else
      loaded[target] = false
    end
  end
  return loaded[target] or nil
end

local function image(el)
  if is_data(el.src) then
    return nil
  end
  local name = load(el.src)
  if name then
    el.src = name
    return el
  end
  warn("image", el.src)
  return pandoc.Span(el.caption)
end

-- The EPUB writer opens the src and poster of raw HTML tags. A tag with one that can't be read, or that this
-- does not recognize, is left out.
local function raw(el)
  if not IS_EPUB or not el.format:match("^html") then
    return nil
  end
  local text = el.text
  local found, replaced, refused = 0, 0, nil
  for _, name in ipairs({ "src", "poster" }) do
    for _ in text:lower():gmatch("%f[%w]" .. name .. "%f[%W]") do
      found = found + 1
    end
  end
  local parts, position = {}, 1
  while true do
    local _, stop, name = text:find("%f[%w](%a+)%s*=%s*", position)
    if not stop then
      break
    end
    local quote = text:match("^[\"']", stop + 1)
    local close = quote and text:find(quote, stop + 2, true)
    local target, after
    if close then
      target, after = text:sub(stop + 2, close - 1), close + 1
    else
      target = text:match("^[^%s>]*", stop + 1)
      if text:sub(stop + 1 + #target, stop + 1 + #target) == ">" then
        target = target:gsub("/$", "")
      end
      after = stop + 1 + #target
    end
    local lowered = name:lower()
    if lowered == "src" or lowered == "poster" then
      replaced = replaced + 1
      local media = is_data(target) and target or load(target)
      refused = refused or (not media and target)
      table.insert(parts, text:sub(position, stop) .. '"' .. (media or ""):gsub('"', "&quot;") .. '"')
    else
      table.insert(parts, text:sub(position, after - 1))
    end
    position = after
  end
  if refused or found ~= replaced then
    warn("raw HTML with", refused or "an attribute that can't be read")
    return {}
  end
  el.text = table.concat(parts) .. text:sub(position)
  return el
end

-- Metadata that names files which Pandoc opens by itself.
local function metadata(meta)
  local function allowed(value, key)
    local target = pandoc.utils.stringify(value)
    if target == "" or is_web(target) or is_data(target) then
      return value
    end
    local real = paths.allowed(paths.resolve(target))
    if not real then
      warn(key, target)
    end
    return real
  end
  for _, key in ipairs({ "cover-image", "csl", "citation-style", "citation-abbreviations", "css", "stylesheet", "stylesheets" }) do
    local value = meta[key]
    if pandoc.utils.type(value) == "List" then
      local kept = {}
      for _, item in ipairs(value) do
        table.insert(kept, allowed(item, key))
      end
      meta[key] = #kept > 0 and kept or nil
    elseif value ~= nil then
      meta[key] = allowed(value, key)
    end
  end
  return meta
end

if FORMAT:match("^html") then
  return { { Meta = metadata } }
end

return {
  { Meta = metadata },
  { Image = image, RawInline = raw, RawBlock = raw },
}

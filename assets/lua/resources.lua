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

local function warn(what, target)
  io.stderr:write("[resources] left out " .. what .. " " .. target .. ": " .. paths.NOT_ALLOWED .. "\n")
end

local function is_web_or_data(target)
  local lowered = target:lower()
  return lowered:match("^https?://") or lowered:match("^data:")
end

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

-- The media bag's name for a local file, or nil when it may not be read.
local function load(target)
  if loaded[target] == nil then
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
  if is_web_or_data(el.src) then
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
  local found, replaced, refused = 0, 0, nil
  for _, name in ipairs({ "src", "poster" }) do
    for _ in el.text:lower():gmatch("%f[%w]" .. name .. "%f[%W]") do
      found = found + 1
    end
  end
  local text = el.text:gsub("%f[%w](%a+)(%s*=%s*)([\"'])(.-)%3", function(name, equals, quote, target)
    local lowered = name:lower()
    if lowered ~= "src" and lowered ~= "poster" then
      return nil
    end
    replaced = replaced + 1
    if is_web_or_data(target) then
      return nil
    end
    local media = load(target)
    refused = refused or (not media and target)
    return name .. equals .. quote .. (media or "") .. quote
  end)
  if refused or found ~= replaced then
    warn("raw HTML with", refused or "an attribute that can't be read")
    return {}
  end
  el.text = text
  return el
end

-- Metadata that names files which Pandoc opens by itself.
local function metadata(meta)
  local function allowed(value, key)
    local target = pandoc.utils.stringify(value)
    if target == "" or is_web_or_data(target) then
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

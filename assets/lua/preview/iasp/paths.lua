--[[
Stands in for ../../iasp/paths.lua while the editor's preview renders (src/editor-preview.ts puts this folder first on
LUA_PATH). Pandoc runs in a new folder that holds only the files an application sent, written there as plain files, so
paths are worked out from their text alone. Nothing is run and no path outside that folder is looked at.
]]
local system = pandoc.system

local M = {}

M.NOT_ALLOWED = "not sent, hidden, or outside the project folder"

local root = system.get_working_directory():gsub("/$", "")

-- The absolute path of a target, or nil when it leaves the folder or is hidden.
local function inside(target)
  if not target or target == "" or target:find("%z") then
    return nil
  end
  if target:sub(1, #root + 1) == root .. "/" then
    target = target:sub(#root + 2)
  elseif target:sub(1, 1) == "/" then
    return nil
  end
  local parts = {}
  for part in target:gmatch("[^/]+") do
    if part == ".." then
      if #parts == 0 then
        return nil
      end
      table.remove(parts)
    elseif part ~= "." then
      if part:sub(1, 1) == "." then
        return nil
      end
      table.insert(parts, part)
    end
  end
  return #parts > 0 and root .. "/" .. table.concat(parts, "/") or nil
end

function M.resolve(target)
  return inside(target) or (target ~= "" and target or nil)
end

function M.allowed(target)
  return inside(target)
end

return M

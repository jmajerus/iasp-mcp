-- Which files a document may read: used by include.lua and, in iasp-mcp, resources.lua.
local path = pandoc.path
local system = pandoc.system

local M = {}

M.NOT_ALLOWED = "not found, hidden, or outside the project folder"

-- An absolute path for a target, looked up from Pandoc's working directory (the project root).
function M.resolve(target)
  if not target or target == "" then
    return nil
  end

  if path and path.is_absolute and path.is_absolute(target) then
    return target
  end

  local cwd = system.get_working_directory()
  if path and path.normalize then
    return path.normalize(cwd .. "/" .. target)
  end
  return cwd .. "/" .. target
end

-- Pandoc 3.1 has no function that resolves symbolic links, so realpath does it.
-- The path goes to xargs on stdin because pandoc.pipe cannot pass a non-ASCII argument in the C
-- locale.
local function real_path(target)
  if target:find("\0", 1, true) then
    return nil
  end
  local ok, output = pcall(pandoc.pipe, "xargs", { "-0", "realpath", "-q" }, target)
  if not ok then
    return nil
  end
  local real = output:gsub("\n$", "")
  if real == "" then
    return nil
  end
  return real
end

-- Windows has no realpath: '.' and '..' are worked out from the text, and links are not followed.
local function collapse_path(target)
  local parts = {}
  for _, part in ipairs(path.split(path.normalize(target))) do
    if part == ".." then
      if #parts > 1 then
        table.remove(parts)
      end
    elseif part ~= "." then
      table.insert(parts, part)
    end
  end
  return path.join(parts)
end

local ON_WINDOWS = system.os == "mingw32"
local canonical_path = ON_WINDOWS and collapse_path or real_path

-- Whether target is in folder, and not in a hidden file or folder there (a name that starts with '.').
local function is_within(folder, target)
  local prefix = folder:sub(-1) == path.separator and folder or folder .. path.separator
  if ON_WINDOWS then -- File names there ignore case.
    folder, prefix, target = folder:lower(), prefix:lower(), target:lower()
  end
  if target == folder then
    return true
  end
  local rest = path.separator .. target:sub(#prefix + 1)
  return target:sub(1, #prefix) == prefix and not rest:find(path.separator .. ".", 1, true)
end

local roots = nil

-- The folders a document may read from: the project root (Pandoc's working directory) and the
-- folder of each input file. A file included by an included file is under one of these too.
local function get_roots()
  if roots then
    return roots
  end
  roots = {}
  local cwd = system.get_working_directory()
  local folders = { cwd }
  for _, input in ipairs(PANDOC_STATE and PANDOC_STATE.input_files or {}) do
    if input ~= "-" then
      table.insert(folders, path.directory(M.resolve(input)))
    end
  end
  for _, folder in ipairs(folders) do
    local real = canonical_path(folder)
    if real then
      table.insert(roots, real)
    end
  end
  if #roots == 0 then
    io.stderr:write("[paths] cannot check file paths: the realpath and xargs commands are needed\n")
  end
  return roots
end

-- The real path of a target, or nil when it is outside the folders above, is hidden, or does not
-- resolve. Every file and folder a document names is read through the path returned here.
function M.allowed(target)
  local folders = get_roots()
  local real = #folders > 0 and canonical_path(target)
  if not real then
    return nil
  end
  for _, root in ipairs(folders) do
    if is_within(root, real) then
      return real
    end
  end
  return nil
end

return M

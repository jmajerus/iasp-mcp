-- title_once.lua
-- For an HTML page, which shows the document's title above the text: a leading level-1 heading that says the same is left
-- out, also when a wrapper such as `::: {.article}` is around it. Runs after title_from_first_heading.lua, which makes the
-- title of that heading when the document gives none.

local function words(value)
  return (pandoc.utils.stringify(value):gsub("%s+", " "):gsub("^ ", ""):gsub(" $", ""))
end

-- The blocks without that heading, or nil when they don't start with it.
local function without(blocks, title)
  for i, block in ipairs(blocks) do
    if block.t == "Header" and block.level == 1 and words(block.content) == title then
      -- Links to the heading still need its place.
      if block.identifier == "" then blocks:remove(i) else blocks[i] = pandoc.Div({}, pandoc.Attr(block.identifier)) end
      return blocks
    elseif block.t == "Div" then
      local content = without(block.content, title)
      if not content then return nil end
      block.content = content
      blocks[i] = block
      return blocks
    elseif block.t ~= "RawBlock" then
      return nil
    end
  end
end

function Pandoc(doc)
  local blocks = doc.meta.title and without(doc.blocks, words(doc.meta.title))
  return blocks and pandoc.Pandoc(blocks, doc.meta) or nil
end

import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export interface IncludeFolders {
  /** The project root: include paths are normally written from here. */
  rootDir: string;
  /** The folder of the document being rendered (default: the project root). */
  sourceDir?: string;
  /** The folder of the file that has the directive, when that is itself an included file (default: `sourceDir`). */
  currentDir?: string;
}

function realPathOf(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null; // missing, unreadable, or not a valid path
  }
}

/** Whether `path` is in `folder`, and not in a hidden file or folder there (a name that starts with `.`, as `..` does). */
function isWithin(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return !isAbsolute(rel) && !rel.split(sep).some((part) => part.startsWith("."));
}

/**
 * The real path of the file or folder an `.include` target names, looked up from the project root and then from the including
 * file's folder; null when there is none. A target must be under the project root or the document's folder once
 * `..` and symbolic links are resolved, and not hidden there; any other is treated as missing. The other files a
 * document names follow the same rule. assets/lua/iasp/paths.lua has it for the Pandoc formats.
 */
export function resolveIncludePath(target: string, folders: IncludeFolders): string | null {
  const { rootDir, sourceDir = rootDir, currentDir = sourceDir } = folders;
  const allowed = [rootDir, sourceDir].map(realPathOf).filter((folder) => folder !== null);
  for (const from of [rootDir, currentDir]) {
    const realPath = realPathOf(resolve(from, target));
    if (realPath !== null && allowed.some((folder) => isWithin(folder, realPath))) return realPath;
  }
  return null;
}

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

export interface ResolvedInclude {
  /** The path as the directive names it; the included file's own relative paths start from its folder. */
  path: string;
  /** The file itself, with every symbolic link resolved. Read this one. */
  realPath: string;
}

function realPathOf(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null; // missing, unreadable, or not a valid path
  }
}

function isWithin(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * The file or folder an `.include` target names, looked up from the project root and then from the including
 * file's folder; null when there is none. A target must be under the project root or the document's folder once
 * `..` and symbolic links are resolved, and one elsewhere is treated as missing (assets/lua/iasp/include.lua
 * has the same rule for the Pandoc formats).
 */
export function resolveIncludePath(target: string, folders: IncludeFolders): ResolvedInclude | null {
  const { rootDir, sourceDir = rootDir, currentDir = sourceDir } = folders;
  const allowed = [rootDir, sourceDir].map(realPathOf).filter((folder) => folder !== null);
  for (const from of [rootDir, currentDir]) {
    const path = resolve(from, target);
    const realPath = realPathOf(path);
    if (realPath !== null && allowed.some((folder) => isWithin(folder, realPath))) return { path, realPath };
  }
  return null;
}

import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

export function isWithin(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return (
    path === "" ||
    (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
  );
}

export function isStrictlyWithin(parent: string, child: string): boolean {
  return relative(parent, child) !== "" && isWithin(parent, child);
}

export async function canonicalPath(path: string): Promise<string> {
  const details = await lstat(path);
  return details.isSymbolicLink()
    ? join(await realpath(dirname(path)), basename(path))
    : realpath(path);
}

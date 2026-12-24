import { lstat } from "node:fs/promises";

const ABSENT_CODES = new Set(["ENOENT", "ENOTDIR"]);
const UNREADABLE_CODES = new Set(["EACCES", "EPERM"]);

export function isAbsentError(error: unknown): boolean {
  return ABSENT_CODES.has((error as NodeJS.ErrnoException).code ?? "");
}

export function isInaccessibleError(error: unknown): boolean {
  return (
    isAbsentError(error) ||
    UNREADABLE_CODES.has((error as NodeJS.ErrnoException).code ?? "")
  );
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isInaccessibleError(error)) return false;
    throw error;
  }
}

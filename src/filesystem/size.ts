import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

import { mapWithConcurrency } from "./concurrency";
import { isInaccessibleError } from "./exists";

const FILESYSTEM_CONCURRENCY = 128;

export interface PathMeasurement {
  size: number;
  modifiedAt: number;
}

export async function calculateSize(path: string): Promise<number> {
  return (await measurePath(path)).size;
}

export async function measurePath(path: string): Promise<PathMeasurement> {
  const details = await lstat(path);
  const measurement = { size: details.size, modifiedAt: details.mtimeMs };
  if (!details.isDirectory()) return measurement;

  let directories = [path];
  while (directories.length > 0) {
    const batches = await mapWithConcurrency(
      directories,
      FILESYSTEM_CONCURRENCY,
      async (directory) => {
        try {
          return (await readdir(directory)).map((name) =>
            join(directory, name),
          );
        } catch (error) {
          if (isInaccessibleError(error)) return [];
          throw error;
        }
      },
    );
    const nextDirectories: string[] = [];
    await mapWithConcurrency(
      batches.flat(),
      FILESYSTEM_CONCURRENCY,
      async (entryPath) => {
        try {
          const entry = await lstat(entryPath);
          if (entry.isDirectory()) nextDirectories.push(entryPath);
          measurement.size += entry.size;
          if (entry.mtimeMs > measurement.modifiedAt)
            measurement.modifiedAt = entry.mtimeMs;
        } catch (error) {
          if (!isInaccessibleError(error)) throw error;
        }
      },
    );
    directories = nextDirectories;
  }

  return measurement;
}

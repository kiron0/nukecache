import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

import { mapWithConcurrency } from "../filesystem/concurrency";
import { isInaccessibleError, pathExists } from "../filesystem/exists";
import type { CacheCandidate, CacheSafety, ProjectContext } from "../types";

const DIRECTORY_CONCURRENCY = 32;

export { pathExists };

export function candidate(
  id: string,
  name: string,
  path: string,
  tool: string,
  description: string,
  consequences: string[],
  safety: CacheSafety = "safe",
): CacheCandidate {
  return {
    id,
    name,
    path,
    scope: "project",
    safety,
    tool,
    description,
    consequences,
  };
}

export async function existingCandidates(
  context: ProjectContext,
  definitions: CacheCandidate[],
): Promise<CacheCandidate[]> {
  const checks = await Promise.all(
    definitions.map(async (definition) => ({
      definition,
      exists: await pathExists(join(context.root, definition.path)),
    })),
  );
  return checks
    .filter((check) => check.exists)
    .map((check) => check.definition);
}

const SKIP_DIRECTORIES = new Set([
  ".angular",
  ".cache",
  ".git",
  ".next",
  ".nuxt",
  ".nx",
  ".parcel-cache",
  ".pnpm-store",
  ".turbo",
  ".vite",
  ".yarn",
  "bower_components",
  "coverage",
  "node_modules",
]);

export async function findFiles(
  root: string,
  predicate: (name: string) => boolean,
  excludedDirectories: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const found: string[] = [];
  let directories = [root];

  while (directories.length > 0) {
    const discovered = await mapWithConcurrency(
      directories,
      DIRECTORY_CONCURRENCY,
      async (directory) => {
        try {
          const entries = await readdir(directory, { withFileTypes: true });
          if (
            directory !== root &&
            entries.some((entry) => entry.name === ".git")
          ) {
            return [];
          }
          const children: string[] = [];
          for (const entry of entries) {
            if (entry.isSymbolicLink()) continue;
            const absolutePath = join(directory, entry.name);
            if (entry.isDirectory()) {
              if (
                !SKIP_DIRECTORIES.has(entry.name) &&
                !excludedDirectories.has(absolutePath)
              )
                children.push(absolutePath);
            } else if (entry.isFile() && predicate(entry.name)) {
              found.push(relative(root, absolutePath).split(sep).join("/"));
            }
          }
          return children;
        } catch (error) {
          if (isInaccessibleError(error)) return [];
          throw error;
        }
      },
    );
    directories = discovered.flat();
  }

  return found.sort();
}

export function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { detectCaches } from "./detect";
import { mapWithConcurrency } from "./filesystem/concurrency";
import { isWithin } from "./filesystem/paths";
import { listToolProcesses, type ToolProcess } from "./process/active";
import { assertDirectory, ROOT_MARKERS } from "./project/root";
import type { CacheTarget, DetectionResult, DetectionWarning } from "./types";

const MAX_DEPTH = 6;
const DIRECTORY_CONCURRENCY = 32;
const PROJECT_CONCURRENCY = 4;
const DAY_MS = 24 * 60 * 60 * 1000;

const PRUNE_DIRS = new Set([
  "Pods",
  "bower_components",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "venv",
]);

const SYSTEM_DIRS = new Set(
  ["Library", "AppData"].map((name) => join(homedir(), name)),
);

export type SweepTarget = CacheTarget & { projectRoot: string };

export interface SweepProjectResult {
  root: string;
  detection: DetectionResult;
}

export interface SweepResult {
  baseDir: string;
  scannedProjects: number;
  projects: SweepProjectResult[];
  skipped: Array<{ root: string; reason: string }>;
  warnings: DetectionWarning[];
  allTargets: SweepTarget[];
  totalBytes: number;
}

export async function sweep(
  baseDir: string,
  options: {
    days?: number;
    ignore?: string[];
    processes?: readonly ToolProcess[];
  } = {},
): Promise<SweepResult> {
  const resolved = resolve(baseDir);
  await assertDirectory(resolved, "Sweep target");
  const roots = await findProjectRoots(resolved);
  const nestedRoots = new Set(roots);
  const warnings: DetectionWarning[] = [];
  const processes =
    options.processes ??
    (await listToolProcesses().catch(() => {
      warnings.push({
        tool: "processes",
        message:
          "Running tools could not be checked, so caches in use are not detected",
      });
      return [];
    }));

  const cutoff =
    options.days === undefined
      ? Number.POSITIVE_INFINITY
      : Date.now() - options.days * DAY_MS;
  const skipped: SweepResult["skipped"] = [];
  const detected = (
    await mapWithConcurrency(roots, PROJECT_CONCURRENCY, async (root) => {
      try {
        const detection = await detectCaches({
          cwd: root,
          scope: "project",
          nestedRoots,
          processes,
          ...(options.ignore ? { ignore: options.ignore } : {}),
        });
        return [{ root, detection }];
      } catch (error) {
        skipped.push({
          root,
          reason: error instanceof Error ? error.message : String(error),
        });
        return [];
      }
    })
  ).flat();

  const containers = ancestorPaths(
    resolved,
    detected.flatMap(({ detection }) =>
      detection.targets.map(({ absolutePath }) => absolutePath),
    ),
  );
  const projects = detected
    .map(({ root, detection }) => ({
      root,
      detection: {
        ...detection,
        targets: detection.targets.filter(
          (target) =>
            target.modifiedAt <= cutoff && !containers.has(target.absolutePath),
        ),
      },
    }))
    .filter(({ detection }) => detection.targets.length > 0)
    .sort(
      (left, right) =>
        totalSize(right.detection.targets) - totalSize(left.detection.targets),
    );
  const allTargets = projects
    .flatMap(({ root, detection }) =>
      detection.targets.map((target) => ({ ...target, projectRoot: root })),
    )
    .sort((left, right) => right.size - left.size);

  return {
    baseDir: resolved,
    scannedProjects: roots.length,
    projects,
    skipped,
    warnings,
    allTargets,
    totalBytes: totalSize(allTargets),
  };
}

export async function findProjectRoots(baseDir: string): Promise<string[]> {
  const roots: string[] = [];
  let directories = [baseDir];
  for (let depth = 0; depth <= MAX_DEPTH && directories.length > 0; depth++) {
    const children = await mapWithConcurrency(
      directories,
      DIRECTORY_CONCURRENCY,
      async (directory) => {
        const entries = await readdir(directory, { withFileTypes: true }).catch(
          () => [],
        );
        const names = new Set(entries.map(({ name }) => name));
        if (ROOT_MARKERS.some((marker) => names.has(marker)))
          roots.push(directory);
        return entries
          .filter(
            (entry) =>
              entry.isDirectory() &&
              !entry.name.startsWith(".") &&
              !PRUNE_DIRS.has(entry.name),
          )
          .map((entry) => join(directory, entry.name))
          .filter((path) => !isSystemDirectory(path, baseDir));
      },
    );
    directories = children.flat();
  }
  return roots.sort();
}

function ancestorPaths(baseDir: string, paths: readonly string[]): Set<string> {
  const ancestors = new Set<string>();
  for (const path of paths) {
    let current = dirname(path);
    while (current !== baseDir && !ancestors.has(current)) {
      ancestors.add(current);
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return ancestors;
}

function isSystemDirectory(path: string, baseDir: string): boolean {
  return SYSTEM_DIRS.has(path) && !isWithin(path, baseDir);
}

function totalSize(targets: readonly CacheTarget[]): number {
  return targets.reduce((sum, target) => sum + target.size, 0);
}

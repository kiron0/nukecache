import { lstat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import {
  applyIgnoreRules,
  mergeOverlaps,
  type MergedCandidate,
} from "./cleanup/overlaps";
import { builtInDetectors } from "./detectors";
import { candidate, slug } from "./detectors/helpers";
import { detectPackageManagerCaches } from "./detectors/package-managers";
import { isInaccessibleError, pathExists } from "./filesystem/exists";
import { isStrictlyWithin } from "./filesystem/paths";
import { assertSafeProjectTarget } from "./filesystem/safety";
import { measurePath } from "./filesystem/size";
import {
  findActiveTools,
  listToolProcesses,
  type ToolProcess,
} from "./process/active";
import { loadConfig } from "./project/config";
import { findTrackedByGit } from "./project/git";
import { detectPackageManagers } from "./project/package-manager";
import { createProjectContext } from "./project/root";
import type {
  CacheCandidate,
  CacheTarget,
  CustomCacheDefinition,
  DetectionWarning,
  DetectOptions,
  ProjectContext,
  DetectionResult,
} from "./types";

export type { DetectionResult } from "./types";

export async function detectCaches(
  options: DetectOptions = {},
): Promise<DetectionResult> {
  const context: ProjectContext = {
    ...(await createProjectContext(options.cwd)),
    ...(options.nestedRoots ? { nestedRoots: options.nestedRoots } : {}),
  };
  const config = options.config ?? (await loadConfig(context.root));
  const scope =
    options.scope ??
    config.defaultScope ??
    (config.showGlobal ? "all" : "project");
  const includeProject = scope === "project" || scope === "all";
  const includeGlobal = scope === "global" || scope === "all";
  const packageManagers =
    options.packageManagers ??
    config.packageManagers ??
    (await detectPackageManagers(context));
  const detected = includeProject
    ? (
        await Promise.all(
          builtInDetectors.map((detector) => detector.detect(context)),
        )
      ).flat()
    : [];
  const custom = includeProject
    ? await detectCustomCaches(
        context,
        config.custom ?? [],
        config.include ?? [],
      )
    : [];
  const packageManagerDetection = includeGlobal
    ? await detectPackageManagerCaches(context, packageManagers)
    : { candidates: [], warnings: [] };
  const ignored = new Set([
    ...(config.ignore ?? []),
    ...(options.ignore ?? []),
  ]);
  const located = [
    ...detected,
    ...custom,
    ...packageManagerDetection.candidates,
  ]
    .filter((item) => scope === "all" || item.scope === scope)
    .map((item) => ({
      candidate: item,
      absolutePath: absoluteCandidatePath(context.root, item),
    }));
  const { kept, warnings: ignoreWarnings } = applyIgnoreRules(
    located,
    ignored,
    await existingIgnoredPaths(context.root, ignored),
  );
  const merged = mergeOverlaps(kept);

  const trackedPaths = await findTrackedByGit(
    context.root,
    merged
      .filter(({ candidate: item }) => item.scope === "project")
      .map(({ absolutePath }) => absolutePath),
  );
  const [measured, { activeTools, warnings: processWarnings }] =
    await Promise.all([
      Promise.all(
        merged.map(async (item) => ({
          tools: item.tools,
          target: await enrichTarget(
            context,
            item,
            trackedPaths.has(item.absolutePath),
          ),
        })),
      ),
      merged.length === 0
        ? { activeTools: new Map<string, ToolProcess>(), warnings: [] }
        : detectActiveTools(context.root, options.processes),
    ]);
  const targets = measured.flatMap(({ tools, target }) => {
    if (!target) return [];
    const active = tools.flatMap((tool) => activeTools.get(tool) ?? [])[0];
    return active
      ? [
          {
            ...target,
            activeProcess: { pid: active.pid, command: active.command },
          },
        ]
      : [target];
  });
  targets.sort(
    (left, right) =>
      right.size - left.size || left.path.localeCompare(right.path),
  );
  return {
    context,
    config,
    targets,
    packageManagers,
    warnings: [
      ...packageManagerDetection.warnings.filter(
        (warning) => !ignored.has(warning.tool),
      ),
      ...ignoreWarnings,
      ...processWarnings,
    ],
  };
}

async function detectActiveTools(
  root: string,
  processes?: readonly ToolProcess[],
): Promise<{
  activeTools: Map<string, ToolProcess>;
  warnings: DetectionWarning[];
}> {
  try {
    return {
      activeTools: await findActiveTools(
        processes ?? (await listToolProcesses()),
        root,
      ),
      warnings: [],
    };
  } catch {
    return {
      activeTools: new Map(),
      warnings: [
        {
          tool: "processes",
          message:
            "Running tools could not be checked, so caches in use are not detected",
        },
      ],
    };
  }
}

async function existingIgnoredPaths(
  root: string,
  ignored: ReadonlySet<string>,
): Promise<string[]> {
  const paths = [...ignored]
    .map((entry) => resolve(root, entry))
    .filter((path) => isStrictlyWithin(root, path));
  const checks = await Promise.all(paths.map(pathExists));
  return paths.filter((_, index) => checks[index]);
}

async function detectCustomCaches(
  context: ProjectContext,
  definitions: CustomCacheDefinition[],
  include: string[],
): Promise<CacheCandidate[]> {
  const expanded = definitions.flatMap((definition, definitionIndex) =>
    definition.paths.map((path, pathIndex) =>
      candidate(
        definition.id ??
          `custom-${definitionIndex + 1}-${pathIndex + 1}-${slug(definition.name)}`,
        definition.name,
        path,
        definition.id ?? "custom",
        definition.description ?? "Project-specific generated cache.",
        definition.consequences ?? ["Owning tool must recreate this cache."],
        definition.safety ?? "safe",
      ),
    ),
  );

  const included = include.map((path, index) =>
    candidate(
      `include-${index + 1}-${slug(path)}`,
      "Configured cache",
      path,
      "custom",
      "Cache path explicitly included by project configuration.",
      ["Owning tool must recreate this cache."],
    ),
  );

  const all = [...expanded, ...included];
  const checks = await Promise.all(
    all.map(async (definition) => ({
      definition,
      exists: await pathExists(
        resolveCandidatePath(context.root, definition.path),
      ),
    })),
  );
  return checks
    .filter((check) => check.exists)
    .map((check) => check.definition);
}

function resolveCandidatePath(root: string, path: string): string {
  if (isAbsolute(path))
    throw new Error(`Cache path must be project-relative: ${path}`);
  const absolutePath = resolve(root, path);
  if (!isStrictlyWithin(root, absolutePath)) {
    throw new Error(`Cache path escapes project boundary: ${path}`);
  }
  return absolutePath;
}

function absoluteCandidatePath(root: string, target: CacheCandidate): string {
  if (target.scope === "project")
    return resolveCandidatePath(root, target.path);
  if (!isAbsolute(target.path)) {
    throw new Error(`Global cache path must be absolute: ${target.path}`);
  }
  return resolve(target.path);
}

async function enrichTarget(
  context: ProjectContext,
  { candidate: item, absolutePath }: MergedCandidate,
  trackedByGit: boolean,
): Promise<CacheTarget | undefined> {
  try {
    const [measurement, details, unsafeReason] = await Promise.all([
      measurePath(absolutePath),
      lstat(absolutePath),
      item.scope === "project"
        ? findUnsafeReason(context.root, absolutePath)
        : undefined,
    ]);
    return {
      ...item,
      absolutePath,
      createdAt: details.birthtimeMs || details.ctimeMs,
      size: measurement.size,
      modifiedAt: measurement.modifiedAt,
      trackedByGit,
      symlink: details.isSymbolicLink(),
      exists: true,
      ...(unsafeReason ? { unsafeReason } : {}),
    };
  } catch (error) {
    if (isInaccessibleError(error)) return undefined;
    throw error;
  }
}

async function findUnsafeReason(
  root: string,
  path: string,
): Promise<string | undefined> {
  try {
    await assertSafeProjectTarget(root, path);
    return undefined;
  } catch (error) {
    if (isInaccessibleError(error)) throw error;
    return error instanceof Error ? error.message : String(error);
  }
}

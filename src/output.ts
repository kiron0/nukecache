import { basename, relative } from "node:path";

import type {
  CacheTarget,
  CleanupPlan,
  CleanupResult,
  DetectionResult,
  DetectionWarning,
} from "./types";

export const NOT_SELECTED = "Not selected";

const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

export function printable(value: string): string {
  return value.replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, "\uFFFD");
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0)
    throw new RangeError("Bytes must be non-negative");
  if (bytes < 1024) return `${bytes} B`;
  const unitIndex = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    UNITS.length - 1,
  );
  return `${(bytes / 1024 ** unitIndex).toFixed(1)} ${UNITS[unitIndex]}`;
}

export function formatTarget(target: CacheTarget): string {
  const flags = [
    target.safety,
    target.trackedByGit ? "tracked" : undefined,
    target.activeProcess ? "in use" : undefined,
  ]
    .filter(Boolean)
    .join(", ");
  return [
    target.name,
    `  ${target.path}`,
    `  ${formatBytes(target.size)} · ${flags}`,
    `  Last changed: ${formatAge(target.modifiedAt)}`,
    `  Created by: ${target.tool}`,
    `  Purpose: ${target.description}`,
    `  Effect: ${target.consequences.join(" ")}`,
  ]
    .map(printable)
    .join("\n");
}

export function formatLargest(targets: CacheTarget[], limit: number): string {
  const largest = [...targets]
    .sort((left, right) => right.size - left.size)
    .slice(0, limit);
  if (largest.length === 0) return "No supported development caches found.";
  const lines = largest.flatMap((target, index) => [
    `${index + 1}. ${printable(target.name)}  ${formatBytes(target.size)}`,
    `   ${printable(target.path)} · ${target.scope} · ${target.safety}`,
  ]);
  const total = largest.reduce((sum, target) => sum + target.size, 0);
  return `Largest caches\n\n${lines.join("\n")}\n\nShown: ${formatBytes(total)}`;
}

export function formatOld(targets: CacheTarget[], days: number): string {
  if (targets.length === 0) {
    return `No caches unchanged for ${days} days.`;
  }
  return `Caches unchanged for at least ${days} days\n\n${targets
    .map(formatTarget)
    .join("\n\n")}\n\nAge uses the newest file inside each cache.`;
}

export function formatList(targets: CacheTarget[]): string {
  if (targets.length === 0) return "No supported development caches found.";
  const sections = (["project", "global"] as const).flatMap((scope) => {
    const scoped = targets.filter((target) => target.scope === scope);
    if (scoped.length === 0) return [];
    const title = scope === "project" ? "Project caches" : "Global caches";
    return [`${title}\n\n${scoped.map(formatTarget).join("\n\n")}`];
  });
  const total = targets.reduce((sum, target) => sum + target.size, 0);
  return `Detected caches\n\n${sections.join("\n\n")}\n\nTotal: ${formatBytes(total)}`;
}

export function formatProjectSummary(detection: DetectionResult): string {
  const pkgName =
    typeof detection.context.packageJson?.name === "string"
      ? detection.context.packageJson.name
      : basename(detection.context.root);
  const pkgVersion =
    typeof detection.context.packageJson?.version === "string"
      ? `v${detection.context.packageJson.version}`
      : undefined;
  const projectTitle = pkgVersion ? `${pkgName} (${pkgVersion})` : pkgName;

  const tools = [...new Set(detection.targets.map((t) => t.tool))];
  const totalBytes = detection.targets.reduce((sum, t) => sum + t.size, 0);
  const safeBytes = detection.targets
    .filter((t) => t.scope === "project" && t.safety === "safe")
    .reduce((sum, t) => sum + t.size, 0);

  const lines = [
    `Project:  ${projectTitle}`,
    `Root:     ${detection.context.root}`,
  ];
  if (detection.packageManagers.length > 0) {
    lines.push(`Managers: ${detection.packageManagers.join(", ")}`);
  }
  if (tools.length > 0) {
    lines.push(`Tools:    ${tools.join(", ")}`);
  }
  lines.push(
    `Caches:   ${detection.targets.length} found · ${formatBytes(totalBytes)} total (${formatBytes(safeBytes)} safe to clean)`,
  );

  return lines.map(printable).join("\n");
}

export function formatWarnings(warnings: DetectionWarning[]): string {
  return warnings
    .map((warning) =>
      printable(`Warning (${warning.tool}): ${warning.message}`),
    )
    .join("\n");
}

export function formatAge(timestamp: number, now = Date.now()): string {
  const elapsed = Math.max(0, now - timestamp);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function formatPlan(plan: CleanupPlan): string {
  const removable = plan.items.filter((item) => item.action === "remove");
  const skipped = plan.items.filter((item) => item.action === "skip");
  const lines = ["Cleanup plan", ""];
  if (removable.length === 0) lines.push("REMOVE: none");
  else {
    lines.push("REMOVE:");
    lines.push(
      ...removable.map((item) => {
        const method = item.target.cleanup
          ? `  [${item.target.cleanup.command} native cleanup]`
          : "";
        return `  ${printable(item.target.path)}  ${formatBytes(item.target.size)}${method}`;
      }),
    );
  }
  if (skipped.length > 0) {
    lines.push("", "SKIP:");
    lines.push(
      ...skipped.map(
        (item) =>
          `  ${printable(item.target.path)}  ${printable(item.reason ?? "Skipped")}`,
      ),
    );
  }
  lines.push("", `Selected size: ${formatBytes(plan.estimatedBytes)}`);
  return lines.join("\n");
}

export function formatResult(result: CleanupResult): string {
  const lines = ["Cleanup complete", ""];
  if (result.removed.length > 0) {
    lines.push("Removed:");
    lines.push(
      ...result.removed.map(
        (item) => `  ${printable(item.path)}  ${formatBytes(item.bytesFreed)}`,
      ),
    );
  } else {
    lines.push("Removed: none");
  }
  if (result.failed.length > 0) {
    lines.push("", "Failed:");
    lines.push(
      ...result.failed.map(
        (item) => `  ${printable(item.path)}  ${printable(item.error)}`,
      ),
    );
  }
  const skipped = result.skipped.filter(
    ({ reason }) => reason !== NOT_SELECTED,
  );
  if (skipped.length > 0) {
    lines.push("", "Skipped:");
    lines.push(
      ...skipped.map(
        (item) => `  ${printable(item.path)}  ${printable(item.reason)}`,
      ),
    );
  }
  lines.push("", `Freed: ${formatBytes(result.bytesFreed)}`);
  return lines.join("\n");
}

export const THANKS_MESSAGE =
  "\nThanks for using nukecache..!\nFor more visit - nukecache.js.org";

export function printThanks(): void {
  console.log(THANKS_MESSAGE);
}

export function formatSweepTable(
  entries: Array<CacheTarget & { projectRoot: string }>,
  baseDir: string,
  totalBytes: number,
): string {
  if (entries.length === 0) {
    return "No reclaimable caches found in any project.";
  }

  const COL_PROJECT = 28;
  const COL_CACHE = 22;
  const COL_SIZE = 10;

  const header = [
    "PROJECT".padEnd(COL_PROJECT),
    "CACHE".padEnd(COL_CACHE),
    "SIZE".padEnd(COL_SIZE),
    "AGE",
  ].join("  ");

  const rows = entries.map((t) => {
    const proj = truncate(relative(baseDir, t.projectRoot) || ".", COL_PROJECT);
    const cache = truncate(t.path, COL_CACHE);
    const size = formatBytes(t.size).padEnd(COL_SIZE);
    const age = formatAge(t.modifiedAt);
    return [proj.padEnd(COL_PROJECT), cache.padEnd(COL_CACHE), size, age].join(
      "  ",
    );
  });

  return formatTable(
    `Sweeping ${baseDir}`,
    header,
    rows,
    `Total reclaimable: ${formatBytes(totalBytes)}`,
  );
}

function formatTable(
  title: string,
  header: string,
  rows: string[],
  footer: string,
): string {
  const divider = "-".repeat(header.length);
  return [title, "", header, divider, ...rows, divider, footer].join("\n");
}

export function formatReclaimPlan(
  candidates: CacheTarget[],
  targetBytes: number,
): string {
  if (candidates.length === 0) {
    return `No safe candidates found to reclaim ${formatBytes(targetBytes)}.`;
  }

  const estimated = candidates.reduce((sum, t) => sum + t.size, 0);
  const COL_SIZE = 10;
  const COL_PATH = 30;

  const header = [
    "SIZE".padEnd(COL_SIZE),
    "CACHE".padEnd(COL_PATH),
    "AGE",
  ].join("  ");

  const rows = candidates.map((t) => {
    const size = formatBytes(t.size).padEnd(COL_SIZE);
    const path = truncate(t.path, COL_PATH).padEnd(COL_PATH);
    const age = formatAge(t.modifiedAt);
    return [size, path, age].join("  ");
  });

  return [
    `Need to reclaim: ${formatBytes(targetBytes)}`,
    "",
    "Selected safest candidates:",
    "",
    header,
    ...rows,
    "",
    `Estimated: ${formatBytes(estimated)}`,
    ...(estimated < targetBytes
      ? [
          `Short by ${formatBytes(targetBytes - estimated)}: nothing else is safe to remove.`,
        ]
      : []),
  ].join("\n");
}

function truncate(value: string, max: number): string {
  const text = printable(value);
  return text.length <= max ? text : `\u2026${text.slice(-(max - 1))}`;
}

export function formatOrphaned(
  orphaned: Array<{ target: CacheTarget; reason: string }>,
): string {
  if (orphaned.length === 0) return "No orphaned caches detected.";

  const COL_CACHE = 24;
  const COL_SIZE = 10;

  const header = [
    "CACHE".padEnd(COL_CACHE),
    "SIZE".padEnd(COL_SIZE),
    "REASON",
  ].join("  ");

  const rows = orphaned.map(({ target, reason }) => {
    const cache = truncate(target.path, COL_CACHE).padEnd(COL_CACHE);
    const size = formatBytes(target.size).padEnd(COL_SIZE);
    return [cache, size, reason].join("  ");
  });

  const total = orphaned.reduce((sum, { target }) => sum + target.size, 0);

  return formatTable(
    "Orphaned caches",
    header,
    rows,
    `Total: ${formatBytes(total)}`,
  );
}

export function formatDockerUsage(
  buildCacheSize: number,
  buildCacheReclaimable: number,
): string {
  const lines = [
    "Docker build cache",
    "",
    `  Size:        ${formatBytes(buildCacheSize)}`,
    `  Reclaimable: ${formatBytes(buildCacheReclaimable)}`,
  ];
  return lines.join("\n");
}

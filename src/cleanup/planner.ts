import { NOT_SELECTED } from "../output";
import type { CacheTarget, CleanupPlan, CleanupPlanItem } from "../types";

export interface PlanOptions {
  selectedIds?: Iterable<string>;
  safeOnly?: boolean;
  allowGlobal?: boolean;
  allowRebuild?: boolean;
  allowActive?: boolean;
}

export function createCleanupPlan(
  root: string,
  targets: CacheTarget[],
  options: PlanOptions = {},
): CleanupPlan {
  const selected = options.selectedIds
    ? new Set(options.selectedIds)
    : undefined;
  const safeOnly = options.safeOnly ?? true;
  const allowRebuild = options.allowRebuild ?? !safeOnly;
  const allowActive = options.allowActive ?? options.allowRebuild ?? false;

  const items: CleanupPlanItem[] = targets.map((target) => {
    if (selected && !selected.has(target.id)) {
      return { target, action: "skip", reason: NOT_SELECTED };
    }
    if (target.trackedByGit) {
      return { target, action: "skip", reason: "Tracked by Git" };
    }
    if (target.unsafeReason) {
      return { target, action: "skip", reason: target.unsafeReason };
    }
    if (target.activeProcess && !allowActive) {
      return {
        target,
        action: "skip",
        reason: `In use by ${processName(target)} (PID ${target.activeProcess.pid}) — use --force to override`,
      };
    }
    if (target.scope === "global") {
      if (!options.allowGlobal) {
        return { target, action: "skip", reason: "Global cleanup not enabled" };
      }
      if (target.safety !== "global" || !target.cleanup) {
        return { target, action: "skip", reason: "Unsupported global cleanup" };
      }
      return { target, action: "remove" };
    }
    if (target.safety === "rebuild" && allowRebuild) {
      return { target, action: "remove" };
    }
    if (target.safety !== "safe") {
      return {
        target,
        action: "skip",
        reason: `Safety level is ${target.safety}`,
      };
    }
    return { target, action: "remove" };
  });

  return {
    root,
    items,
    estimatedBytes: items.reduce(
      (total, item) =>
        total + (item.action === "remove" ? item.target.size : 0),
      0,
    ),
  };
}

function processName(target: CacheTarget): string {
  const executable = target.activeProcess?.command.split(" ")[0] ?? "";
  const name = executable.split(/[\\/]/u).at(-1) ?? "";
  return /^(?:node|bun|deno|sh|bash|zsh|)(?:\.exe)?$/iu.test(name)
    ? target.tool
    : name;
}

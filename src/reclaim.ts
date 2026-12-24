import type { CacheTarget } from "./types";

export function selectReclaimCandidates(
  targets: CacheTarget[],
  targetBytes: number,
  options: { safeOnly?: boolean; allowActive?: boolean } = {},
): CacheTarget[] {
  const eligible = targets.filter(
    (t) =>
      !t.trackedByGit &&
      !t.symlink &&
      !t.unsafeReason &&
      (!t.activeProcess || options.allowActive === true) &&
      t.scope === "project" &&
      (t.safety === "safe" ||
        (t.safety === "rebuild" && options.safeOnly !== true)),
  );

  const scored = eligible.map((t) => ({
    target: t,
    safePriority: t.safety === "safe" ? 0 : 1,
    age: t.modifiedAt,
    size: t.size,
  }));

  scored.sort(
    (a, b) =>
      a.safePriority - b.safePriority || a.age - b.age || b.size - a.size,
  );

  const selected: CacheTarget[] = [];
  let accumulated = 0;

  for (const { target } of scored) {
    if (accumulated >= targetBytes) break;
    selected.push(target);
    accumulated += target.size;
  }

  return selected;
}

const UNIT_EXPONENTS: Record<string, number> = {
  b: 0,
  kb: 1,
  mb: 2,
  gb: 3,
  tb: 4,
  pb: 5,
};

export function tryParseBytes(raw: string, base = 1024): number | undefined {
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb|tb|pb)?$/i);
  if (!match) return undefined;
  const unit = (match[2] ?? "b").toLowerCase();
  return Math.round(Number(match[1]) * base ** (UNIT_EXPONENTS[unit] ?? 0));
}

export function parseSize(raw: string): number {
  const bytes = tryParseBytes(raw);
  if (bytes === undefined) {
    throw new Error(
      `Invalid size "${raw}". Examples: 500mb, 5gb, 1.5gb, 200mb`,
    );
  }
  if (bytes <= 0) throw new Error(`Size must be positive: ${raw}`);
  return bytes;
}

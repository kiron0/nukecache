import { isStrictlyWithin, isWithin } from "../filesystem/paths";
import type { CacheCandidate, CacheSafety, DetectionWarning } from "../types";

export interface LocatedCandidate {
  candidate: CacheCandidate;
  absolutePath: string;
}

export interface MergedCandidate extends LocatedCandidate {
  tools: string[];
}

const SAFETY_ORDER: CacheSafety[] = [
  "safe",
  "rebuild",
  "global",
  "reinstall",
  "dangerous",
];

export function applyIgnoreRules(
  located: readonly LocatedCandidate[],
  ignored: ReadonlySet<string>,
  ignoredPaths: readonly string[],
): { kept: LocatedCandidate[]; warnings: DetectionWarning[] } {
  const isIgnored = ({ candidate }: LocatedCandidate) =>
    ignored.has(candidate.id) ||
    ignored.has(candidate.tool) ||
    ignored.has(candidate.path);
  const preserved = [
    ...ignoredPaths,
    ...located.filter(isIgnored).map(({ absolutePath }) => absolutePath),
  ];
  const kept: LocatedCandidate[] = [];
  const warnings: DetectionWarning[] = [];

  for (const item of located) {
    if (
      isIgnored(item) ||
      preserved.some((path) => isWithin(path, item.absolutePath))
    ) {
      continue;
    }
    if (preserved.some((path) => isStrictlyWithin(item.absolutePath, path))) {
      warnings.push({
        tool: item.candidate.tool,
        message: `${item.candidate.path} was left out because it contains an ignored cache`,
      });
      continue;
    }
    kept.push(item);
  }
  return { kept, warnings };
}

export function mergeOverlaps(
  located: readonly LocatedCandidate[],
): MergedCandidate[] {
  const sorted = [...located].sort(
    (left, right) =>
      left.absolutePath.length - right.absolutePath.length ||
      left.absolutePath.localeCompare(right.absolutePath),
  );
  const accepted: MergedCandidate[] = [];
  for (const item of sorted) {
    const parent = accepted.find(({ absolutePath }) =>
      isWithin(absolutePath, item.absolutePath),
    );
    if (parent) absorb(parent, item.candidate);
    else accepted.push({ ...item, tools: [item.candidate.tool] });
  }
  return withUniqueIds(accepted);
}

function absorb(parent: MergedCandidate, child: CacheCandidate): void {
  if (!parent.tools.includes(child.tool)) parent.tools.push(child.tool);
  if (parent.candidate.scope !== "project") return;
  if (
    SAFETY_ORDER.indexOf(child.safety) <=
    SAFETY_ORDER.indexOf(parent.candidate.safety)
  ) {
    return;
  }
  parent.candidate = {
    ...parent.candidate,
    safety: child.safety,
    consequences: [
      ...new Set([...parent.candidate.consequences, ...child.consequences]),
    ],
  };
}

function withUniqueIds(items: MergedCandidate[]): MergedCandidate[] {
  const used = new Set<string>();
  return items.map((item) => {
    let id = item.candidate.id;
    for (let suffix = 2; used.has(id); suffix++)
      id = `${item.candidate.id}-${suffix}`;
    used.add(id);
    return { ...item, candidate: { ...item.candidate, id } };
  });
}

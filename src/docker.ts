import { execFileAsync } from "./process/command";
import { tryParseBytes } from "./reclaim";

export interface DockerDiskUsage {
  buildCacheSize: number;
  buildCacheReclaimable: number;
}

const DOCKER_UNIT_BASE = 1000;

async function docker(args: string[], timeout: number): Promise<string> {
  const { stdout } = await execFileAsync("docker", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout,
    windowsHide: true,
  });
  return stdout;
}

export async function getDockerDiskUsage(): Promise<DockerDiskUsage> {
  const usage = parseDockerUsage(
    await docker(["system", "df", "--format", "{{json .}}"], 60_000),
  );
  if (!usage) throw new Error("Docker did not report its build cache size");
  return usage;
}

export async function pruneDockerBuildCache(): Promise<number> {
  return parseReclaimedBytes(
    await docker(["builder", "prune", "--force"], 10 * 60_000),
  );
}

export async function isDockerAvailable(): Promise<boolean> {
  try {
    await docker(["info", "--format", "{{.ServerVersion}}"], 10_000);
    return true;
  } catch {
    return false;
  }
}

export function parseDockerUsage(output: string): DockerDiskUsage | undefined {
  for (const line of output.split("\n").filter((entry) => entry.trim())) {
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.Type === "Build Cache") {
      return {
        buildCacheSize: parseDockerBytes(entry.Size),
        buildCacheReclaimable: parseDockerBytes(entry.Reclaimable),
      };
    }
  }
  return undefined;
}

export function parseReclaimedBytes(output: string): number {
  const match = /^Total(?: reclaimed space)?:\s*([\d.]+\s*[a-z]+)/imu.exec(
    output,
  );
  return parseDockerBytes(match?.[1]);
}

function parseDockerBytes(value: unknown): number {
  if (typeof value !== "string") return 0;
  return tryParseBytes(value.replace(/\s*\(.*$/u, ""), DOCKER_UNIT_BASE) ?? 0;
}

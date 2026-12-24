import { readdir, readFile, readlink, realpath } from "node:fs/promises";
import { dirname, sep } from "node:path";

import { mapWithConcurrency } from "../filesystem/concurrency";
import { isWithin } from "../filesystem/paths";
import { containsRootMarker } from "../project/root";
import { execFileAsync } from "./command";

interface ToolSignature {
  tools: string[];
  binaries: string[];
  packages: string[];
  requires?: RegExp;
}

const TOOL_SIGNATURES: ToolSignature[] = [
  { tools: ["next"], binaries: ["next", "next-server"], packages: ["next"] },
  {
    tools: ["vitest", "vite"],
    binaries: ["vitest"],
    packages: ["vitest"],
  },
  {
    tools: ["vite"],
    binaries: ["vite", "astro", "nuxt", "nuxi", "vitepress"],
    packages: ["vite", "astro", "nuxt", "nuxi", "vitepress"],
  },
  { tools: ["turbo"], binaries: ["turbo"], packages: ["turbo"] },
  { tools: ["jest"], binaries: ["jest"], packages: ["jest", "jest-cli"] },
  {
    tools: ["playwright"],
    binaries: ["playwright"],
    packages: ["playwright", "@playwright/test"],
  },
  { tools: ["cypress"], binaries: ["cypress"], packages: ["cypress"] },
  {
    tools: ["angular"],
    binaries: ["ng"],
    packages: ["@angular/cli"],
    requires: /\s(?:serve|build|test|dev|start)\b/iu,
  },
  { tools: ["parcel"], binaries: ["parcel"], packages: ["parcel"] },
];

const DAEMON_PATTERN = /(?:[\\/\s])daemon(?:[\\/\s]|$)/iu;
const PROCESS_CONCURRENCY = 64;
const PROCESS_OPTIONS = {
  encoding: "utf8",
  maxBuffer: 32 * 1024 * 1024,
  timeout: 5_000,
  windowsHide: true,
} as const;

const MATCHERS = TOOL_SIGNATURES.map((signature) => ({
  tools: signature.tools,
  requires: signature.requires,
  pattern: signaturePattern(signature),
}));

export interface ToolProcess {
  pid: number;
  command: string;
  tools: string[];
  cwd?: string;
}

interface RunningProcess {
  pid: number;
  parentPid: number;
  command: string;
}

function signaturePattern({ binaries, packages }: ToolSignature): RegExp {
  const names = binaries.map(escapePattern).join("|");
  const folders = packages
    .map((name) => name.split("/").map(escapePattern).join("[\\\\/]"))
    .join("|");
  return new RegExp(
    `(?:^|[\\\\/\\s(])(?:${names})(?:\\.(?:[cm]?js|cmd|exe))?(?:[\\s)]|$)` +
      `|[\\\\/]node_modules[\\\\/](?:${folders})[\\\\/]`,
    "iu",
  );
}

function escapePattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&");
}

export function matchTools(command: string): string[] {
  if (DAEMON_PATTERN.test(command)) return [];
  const match = MATCHERS.find(
    ({ pattern, requires }) =>
      pattern.test(command) && (requires?.test(command) ?? true),
  );
  return match ? match.tools : [];
}

export async function listToolProcesses(): Promise<ToolProcess[]> {
  const processes = await listProcesses();
  const launchers = findLaunchers(processes, process.pid);
  const matching = processes.flatMap(({ pid, command }) => {
    if (launchers.has(pid)) return [];
    const tools = matchTools(command);
    return tools.length > 0 ? [{ pid, command, tools }] : [];
  });
  if (matching.length === 0) return [];
  const directories = await workingDirectories(matching.map(({ pid }) => pid));
  return matching.map((entry) => {
    const cwd = directories.get(entry.pid);
    return cwd ? { ...entry, cwd } : entry;
  });
}

export function findLaunchers(
  processes: readonly RunningProcess[],
  pid: number,
): Set<number> {
  const parents = new Map(
    processes.map((entry) => [entry.pid, entry.parentPid] as const),
  );
  const launchers = new Set<number>();
  let current: number | undefined = pid;
  while (current !== undefined && !launchers.has(current)) {
    launchers.add(current);
    current = parents.get(current);
  }
  return launchers;
}

export async function findActiveTools(
  processes: readonly ToolProcess[],
  root: string,
): Promise<Map<string, ToolProcess>> {
  const active = new Map<string, ToolProcess>();
  if (processes.length === 0) return active;
  const realRoot = await realpath(root).catch(() => root);
  for (const entry of processes) {
    if (entry.tools.every((tool) => active.has(tool))) continue;
    if (!(await belongsToProject(entry, realRoot))) continue;
    for (const tool of entry.tools) {
      if (!active.has(tool)) active.set(tool, entry);
    }
  }
  return active;
}

async function belongsToProject(
  { command, cwd }: ToolProcess,
  root: string,
): Promise<boolean> {
  if (command.includes(`${root}${sep}`)) return true;
  if (runsFromAncestorPackages(command, root)) return true;
  if (cwd === undefined) return !/[\\/]node_modules[\\/]/u.test(command);
  if (isWithin(root, cwd)) return true;
  return isWithin(cwd, root) && (await containsRootMarker(cwd));
}

function runsFromAncestorPackages(command: string, root: string): boolean {
  let current = root;
  while (dirname(current) !== current) {
    if (command.includes(`${current}${sep}node_modules${sep}`)) return true;
    current = dirname(current);
  }
  return false;
}

async function listProcesses(): Promise<RunningProcess[]> {
  if (process.platform === "linux") return listLinuxProcesses();
  if (process.platform === "win32") return listWindowsProcesses();
  const { stdout } = await execFileAsync(
    "ps",
    ["-axww", "-o", "pid=,ppid=,command="],
    PROCESS_OPTIONS,
  );
  return parsePosixProcesses(stdout);
}

export function parsePosixProcesses(output: string): RunningProcess[] {
  return output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line);
    return match
      ? [
          {
            pid: Number(match[1]),
            parentPid: Number(match[2]),
            command: match[3] ?? "",
          },
        ]
      : [];
  });
}

async function listLinuxProcesses(): Promise<RunningProcess[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/u.test(name));
  const processes = await mapWithConcurrency(
    pids,
    PROCESS_CONCURRENCY,
    async (pid) => {
      const [command, status] = await Promise.all(
        ["cmdline", "stat"].map((name) =>
          readFile(`/proc/${pid}/${name}`, "utf8").catch(() => ""),
        ),
      );
      return {
        pid: Number(pid),
        parentPid: parseLinuxParent(status ?? ""),
        command: (command ?? "").replaceAll("\0", " ").trim(),
      };
    },
  );
  return processes.filter(({ command }) => command !== "");
}

export function parseLinuxParent(status: string): number {
  return Number(
    status
      .slice(status.lastIndexOf(")") + 1)
      .trim()
      .split(" ")[1],
  );
}

async function listWindowsProcesses(): Promise<RunningProcess[]> {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine | ConvertTo-Json -Compress",
    ],
    { ...PROCESS_OPTIONS, timeout: 15_000 },
  );
  return parseWindowsProcesses(stdout);
}

export function parseWindowsProcesses(output: string): RunningProcess[] {
  const parsed: unknown = JSON.parse(output);
  const entries: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  return entries.flatMap((entry) => {
    const {
      ProcessId: pid,
      ParentProcessId: parentPid,
      CommandLine: command,
    } = entry as Record<string, unknown>;
    return typeof pid === "number" && typeof command === "string"
      ? [{ pid, parentPid: Number(parentPid), command }]
      : [];
  });
}

async function workingDirectories(
  pids: readonly number[],
): Promise<Map<number, string>> {
  if (process.platform === "win32") return new Map();
  if (process.platform === "linux") {
    const entries = await mapWithConcurrency(
      pids,
      PROCESS_CONCURRENCY,
      async (pid) =>
        [
          pid,
          await readlink(`/proc/${pid}/cwd`).catch(() => undefined),
        ] as const,
    );
    return new Map(
      entries.filter((entry): entry is [number, string] => Boolean(entry[1])),
    );
  }
  try {
    const { stdout } = await execFileAsync(
      "lsof",
      ["-w", "-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"],
      PROCESS_OPTIONS,
    );
    return parseWorkingDirectories(stdout);
  } catch (error) {
    const stdout = (error as { stdout?: unknown }).stdout;
    return typeof stdout === "string"
      ? parseWorkingDirectories(stdout)
      : new Map();
  }
}

export function parseWorkingDirectories(output: string): Map<number, string> {
  const directories = new Map<number, string>();
  let pid: number | undefined;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (
      line.startsWith("n/") &&
      pid !== undefined &&
      !line.includes("\\x")
    )
      directories.set(pid, line.slice(1));
  }
  return directories;
}

import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { parseCliArgs } from "../src/cli/args";
import { resolveArgs } from "../src/cli/settings";
import { executeCleanup } from "../src/cleanup/executor";
import { createCleanupPlan } from "../src/cleanup/planner";
import { detectCaches } from "../src/detect";
import { parseDockerUsage, parseReclaimedBytes } from "../src/docker";
import { assertSafeProjectTarget } from "../src/filesystem/safety";
import { calculateSize, measurePath } from "../src/filesystem/size";
import { detectOrphanedCaches } from "../src/orphaned";
import { formatResult, formatTarget, printable } from "../src/output";
import {
  findActiveTools,
  findLaunchers,
  listToolProcesses,
  matchTools,
  parseLinuxParent,
  parsePosixProcesses,
  parseWindowsProcesses,
  parseWorkingDirectories,
} from "../src/process/active";
import { windowsCommandLine } from "../src/process/command";
import { saveConfig } from "../src/project/config";
import { findTrackedByGit } from "../src/project/git";
import { assertDirectory } from "../src/project/root";
import { selectReclaimCandidates } from "../src/reclaim";
import { findProjectRoots, sweep } from "../src/sweep";
import {
  checkForUpdate,
  checkUpdateManually,
  FAILURE_BACKOFF_MS,
} from "../src/update";

const execFileAsync = promisify(execFile);
const isWindows = process.platform === "win32";
const isRoot = process.getuid?.() === 0;
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function temporary(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), "nukecache-hard-")));
  directories.push(path);
  return path;
}

async function write(root: string, path: string, content = "x"): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

async function project(files: string[] = []): Promise<string> {
  const root = await temporary();
  await write(root, "package.json", '{"name":"fixture"}');
  for (const file of files) await write(root, file);
  return root;
}

async function commitAll(root: string, ...paths: string[]): Promise<void> {
  await execFileAsync("git", ["init", "--quiet", root]);
  await execFileAsync("git", ["-C", root, "add", "-f", ...paths]);
}

const detect = (root: string, config = {}, ignore: string[] = []) =>
  detectCaches({ cwd: root, config, ignore, processes: [] });

describe("ignored caches", () => {
  it("never removes a folder that contains an ignored cache", async () => {
    const root = await project([
      "node_modules/.cache/turbo/entry",
      "node_modules/.cache/babel/entry",
    ]);
    const result = await detect(root, {}, ["turbo"]);
    expect(result.targets).toEqual([]);
    expect(result.warnings[0]?.message).toContain("contains an ignored cache");
  });

  it("honours an ignored path that no detector knows", async () => {
    const root = await project(["node_modules/.cache/private/entry"]);
    const ignored = await detect(root, {}, ["node_modules/.cache/private"]);
    expect(ignored.targets).toEqual([]);
    const missing = await detect(root, {}, ["node_modules/.cache/absent"]);
    expect(missing.targets).toHaveLength(1);
  });

  it("ignores everything below an ignored folder and normalizes paths", async () => {
    const root = await project(["node_modules/.cache/eslint/entry"]);
    for (const path of ["node_modules/.cache", "./node_modules/.cache/"]) {
      expect((await detect(root, {}, [path])).targets).toEqual([]);
    }
  });
});

describe("overlapping caches", () => {
  it("keeps the strictest safety level of nested definitions", async () => {
    const root = await project([".cache/models/weights"]);
    const result = await detect(root, {
      include: [".cache"],
      custom: [
        { name: "Models", paths: [".cache/models"], safety: "dangerous" },
      ],
    });
    expect(result.targets).toHaveLength(1);
    expect(result.targets[0]).toMatchObject({
      path: ".cache",
      safety: "dangerous",
    });
    const plan = createCleanupPlan(root, result.targets, {
      allowRebuild: true,
    });
    expect(plan.items[0]?.action).toBe("skip");
  });

  it("gives every target its own id", async () => {
    const root = await project([".a/entry", ".b/entry", ".next/cache/entry"]);
    const result = await detect(root, {
      custom: [
        { id: "tool", name: "Tool", paths: [".a", ".b"] },
        { id: "next", name: "Imposter", paths: [".missing", ".a/entry"] },
      ],
    });
    const ids = result.targets.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(["tool", "tool-2", "next"]));
  });
});

describe("path safety", () => {
  it.skipIf(isWindows)(
    "blocks protected folders reached through an inner symlink",
    async () => {
      const root = await project(["src/generated/file"]);
      await symlink(join(root, "src"), join(root, "alias"));
      await expect(
        assertSafeProjectTarget(root, join(root, "alias", "generated")),
      ).rejects.toThrow("Protected project path");
    },
  );

  it.skipIf(isWindows)(
    "blocks a symlink whose parent is outside the project",
    async () => {
      const root = await project();
      const outside = await temporary();
      await symlink(tmpdir(), join(outside, "link"));
      await symlink(outside, join(root, "shared"));
      await expect(
        assertSafeProjectTarget(root, join(root, "shared", "link")),
      ).rejects.toThrow("Target parent resolves outside");
    },
  );

  it("blocks credentials, node_modules, lib and nested repositories", async () => {
    const root = await project([
      ".npmrc",
      "node_modules/pkg/index.js",
      "lib/index.js",
      "vendor/.git/HEAD",
    ]);
    for (const path of [".npmrc", "node_modules", "lib", "vendor"]) {
      await expect(
        assertSafeProjectTarget(root, join(root, path)),
      ).rejects.toThrow("Protected project path");
    }
  });

  it("removes build info stored next to source files", async () => {
    const root = await project(["src/tsconfig.tsbuildinfo"]);
    const { targets } = await detect(root);
    const result = await executeCleanup(createCleanupPlan(root, targets));
    expect(result.removed.map(({ path }) => path)).toEqual([
      "src/tsconfig.tsbuildinfo",
    ]);
  });

  it.skipIf(isWindows)(
    "plans to skip a cache that lives outside the project",
    async () => {
      const root = await project();
      const shared = await temporary();
      await write(shared, ".cache/entry");
      await symlink(shared, join(root, "node_modules"));
      const { targets } = await detect(root);
      const plan = createCleanupPlan(root, targets);
      expect(plan.items[0]).toMatchObject({ action: "skip" });
      expect(plan.items[0]?.reason).toContain("outside project boundary");
      expect(plan.estimatedBytes).toBe(0);
    },
  );

  it("reports a cache that disappeared as skipped", async () => {
    const root = await project([".turbo/entry"]);
    const { targets } = await detect(root);
    await rm(join(root, ".turbo"), { recursive: true });
    const result = await executeCleanup(createCleanupPlan(root, targets));
    expect(result.failed).toEqual([]);
    expect(result.skipped[0]?.reason).toBe("Already removed");
    expect(formatResult(result)).toContain("Already removed");
  });
});

describe("scan resilience", () => {
  it("copes with a file where a cache folder is expected", async () => {
    const root = await project([".cache", ".yarn", ".next"]);
    await expect(detect(root)).resolves.toMatchObject({ targets: [] });
  });

  it.skipIf(isWindows || isRoot)(
    "copes with unreadable folders inside a cache",
    async () => {
      const root = await project([".turbo/open", ".turbo/locked/entry"]);
      await chmod(join(root, ".turbo", "locked"), 0o000);
      try {
        expect((await detect(root)).targets).toHaveLength(1);
      } finally {
        await chmod(join(root, ".turbo", "locked"), 0o755);
      }
    },
  );

  it("uses the newest nested file as the cache age", async () => {
    const root = await project([".turbo/deep/entry"]);
    const old = new Date("2020-01-01");
    await utimes(join(root, ".turbo"), old, old);
    const measured = await measurePath(join(root, ".turbo"));
    expect(measured.modifiedAt).toBeGreaterThan(Date.now() - 60_000);
    expect(measured.size).toBe(await calculateSize(join(root, ".turbo")));
  });

  it("leaves build info inside nested repositories alone", async () => {
    const root = await project([
      "nested/.git/HEAD",
      "nested/tsconfig.tsbuildinfo",
    ]);
    expect((await detect(root)).targets).toEqual([]);
  });

  it("rejects a directory that does not exist", async () => {
    await expect(assertDirectory("/missing/here", "--cwd")).rejects.toThrow(
      "--cwd is not a readable directory",
    );
  });
});

describe("Git tracking", () => {
  it("treats special characters in paths literally", async () => {
    const root = await project([".cache[1]/entry"]);
    await commitAll(root, ".cache[1]");
    const { targets } = await detect(root, { include: [".cache[1]"] });
    expect(targets[0]?.trackedByGit).toBe(true);
  });

  it.skipIf(process.platform !== "darwin")(
    "recognizes tracked folders written with different capitals",
    async () => {
      const root = await project(["Generated/entry"]);
      await commitAll(root, "Generated");
      const path = join(root, "generated");
      expect(await findTrackedByGit(root, [path])).toEqual(new Set([path]));
    },
  );

  it.skipIf(isWindows)("follows inner symlinks to tracked files", async () => {
    const root = await project(["real/entry"]);
    await symlink(join(root, "real"), join(root, "alias"));
    await commitAll(root, "real");
    const path = join(root, "alias", "entry");
    expect(await findTrackedByGit(root, [path])).toEqual(new Set([path]));
  });

  it("ignores repository variables inherited from a Git hook", async () => {
    const root = await project([".tracked/entry"]);
    await commitAll(root, ".tracked");
    const other = await project();
    await commitAll(other, "package.json");
    vi.stubEnv("GIT_DIR", join(other, ".git"));
    vi.stubEnv("GIT_INDEX_FILE", join(other, ".git", "index"));
    try {
      const path = join(root, ".tracked");
      expect(await findTrackedByGit(root, [path])).toEqual(new Set([path]));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.skipIf(isWindows)("does not run a repository's own hooks", async () => {
    const root = await project([".turbo/entry"]);
    await commitAll(root, "package.json");
    const marker = join(root, "executed");
    await write(root, "hook.sh", `#!/bin/sh\ntouch "${marker}"\n`);
    await chmod(join(root, "hook.sh"), 0o755);
    await execFileAsync("git", [
      "-C",
      root,
      "config",
      "core.fsmonitor",
      join(root, "hook.sh"),
    ]);
    await detect(root);
    await expect(lstat(marker)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("running tools", () => {
  it.each([
    ["node /p/node_modules/.bin/vite --port 3000", ["vite"]],
    ["node /p/node_modules/vite/bin/vite.js", ["vite"]],
    ["node (vitest 1)", ["vitest", "vite"]],
    ["next-server (v16.5.3)", ["next"]],
    ["node /p/my app/node_modules/.bin/next dev", ["next"]],
    ["node /p/node_modules/.bin/ng serve", ["angular"]],
    ["/p/node_modules/turbo/bin/turbo run dev", ["turbo"]],
    ["/p/node_modules/turbo/bin/turbo --skip-infer daemon", []],
    ["/usr/bin/invite-users", []],
    ["running build", []],
    ["npx @playwright/mcp", []],
    ["/usr/sbin/sshd", []],
  ])("recognizes %s", (command, tools) => {
    expect(matchTools(command)).toEqual(tools);
  });

  it("only protects the project a tool is running in", async () => {
    const root = await project();
    const other = await project();
    const entry = { pid: 7, command: "next-server (v16)", tools: ["next"] };
    const active = (value: object) =>
      findActiveTools([{ ...entry, ...value }], root);
    expect((await active({ cwd: root })).has("next")).toBe(true);
    expect((await active({ cwd: join(root, "web") })).has("next")).toBe(true);
    expect((await active({ cwd: other })).size).toBe(0);
    expect((await active({ cwd: dirname(root) })).size).toBe(0);
    expect((await active({})).has("next")).toBe(true);
    expect(
      (await active({ command: `node ${other}/node_modules/.bin/next dev` }))
        .size,
    ).toBe(0);
  });

  it("covers a package whose monorepo root runs the tool", async () => {
    const root = await project(["apps/web/package.json"]);
    const command = `node ${join(root, "node_modules", ".bin", "vite")}`;
    const active = await findActiveTools(
      [{ pid: 7, command, tools: ["vite"], cwd: root }],
      join(root, "apps", "web"),
    );
    expect(active.has("vite")).toBe(true);
  });

  it("protects a shared folder when a nested tool is running", async () => {
    const root = await project(["node_modules/.cache/turbo/entry"]);
    const { targets } = await detectCaches({
      cwd: root,
      config: {},
      processes: [{ pid: 7, command: "turbo", tools: ["turbo"], cwd: root }],
    });
    const plan = createCleanupPlan(root, targets);
    expect(plan.items[0]?.reason).toContain("PID 7");
    expect(selectReclaimCandidates(targets, 1)).toEqual([]);
    expect(formatTarget(targets[0]!)).toContain("in use");
  });

  it("parses process listings", () => {
    expect(parsePosixProcesses("  12 1 node vite\n\nbad\n")).toEqual([
      { pid: 12, parentPid: 1, command: "node vite" },
    ]);
    expect(
      parseWindowsProcesses(
        '[{"ProcessId":4,"ParentProcessId":0,"CommandLine":null},{"ProcessId":8,"ParentProcessId":4,"CommandLine":"node vite"}]',
      ),
    ).toEqual([{ pid: 8, parentPid: 4, command: "node vite" }]);
    expect(
      parseWorkingDirectories("p12\nfcwd\nn/a b\np13\nfcwd\nn/caf\\xc3\n"),
    ).toEqual(new Map([[12, "/a b"]]));
  });

  it("finds a tool that is really running in the project", async () => {
    const root = await project();
    const tool = spawn(
      process.execPath,
      ["-e", "setTimeout(() => {}, 60000)", "vite"],
      { cwd: root, stdio: "ignore" },
    );
    try {
      await once(tool, "spawn");
      const processes = await listToolProcesses();
      expect(processes.map(({ pid }) => pid)).toContain(tool.pid);
      const own = processes.filter(({ pid }) => pid === tool.pid);
      expect((await findActiveTools(own, root)).get("vite")?.pid).toBe(
        tool.pid,
      );
    } finally {
      tool.kill();
      await once(tool, "exit");
    }
  }, 30_000);

  it("leaves out the processes that launched nukecache", () => {
    const processes = [
      { pid: 1, parentPid: 0, command: "init" },
      { pid: 5, parentPid: 1, command: 'sh -c "nkc clean && next build"' },
      { pid: 9, parentPid: 5, command: "node nkc clean" },
      { pid: 7, parentPid: 1, command: "next dev" },
    ];
    expect([...findLaunchers(processes, 9)]).toEqual([9, 5, 1, 0]);
    expect(parseLinuxParent("9 (node (x) y) S 5 9 9 0")).toBe(5);
  });

  it("quotes Windows arguments and refuses unsafe ones", () => {
    expect(
      windowsCommandLine("npm", ["config", "--cache=C:\\Users\\A & B\\c\\"]),
    ).toBe('npm config "--cache=C:\\Users\\A & B\\c\\\\"');
    for (const value of ['a"&calc', "%PATH%", "a\nb"]) {
      expect(() => windowsCommandLine("npm", [value])).toThrow(
        "cannot be passed",
      );
    }
  });
});

describe("sweep", () => {
  it("finds packages inside monorepos without counting them twice", async () => {
    const base = await temporary();
    for (const file of [
      "mono/package.json",
      "mono/.turbo/entry",
      "mono/apps/web/package.json",
      "mono/apps/web/.next/cache/entry",
      "mono/apps/web/tsconfig.tsbuildinfo",
      "mono/node_modules/pkg/package.json",
    ]) {
      await write(base, file, file.endsWith(".json") ? "{}" : "x");
    }
    expect(await findProjectRoots(base)).toEqual([
      join(base, "mono"),
      join(base, "mono", "apps", "web"),
    ]);
    const result = await sweep(base, { processes: [] });
    expect(result.allTargets.map(({ path }) => path).sort()).toEqual([
      ".next/cache",
      ".turbo",
      "tsconfig.tsbuildinfo",
    ]);
    expect(result.totalBytes).toBe(
      result.allTargets.reduce((sum, { size }) => sum + size, 0),
    );
  });

  it("respects each project's config, ignore rules and age filter", async () => {
    const base = await temporary();
    await write(base, "a/package.json", "{}");
    await write(base, "a/.turbo/entry");
    await write(base, "a/.swc/entry");
    await write(base, "a/nukecache.config.json", '{"ignore":["turbo"]}');
    await write(base, "b/package.json", "{}");
    await write(base, "b/nukecache.config.json", "{broken");
    const result = await sweep(base, { processes: [] });
    expect(result.allTargets.map(({ path }) => path)).toEqual([".swc"]);
    expect(result.skipped[0]?.reason).toContain("Invalid nukecache.config");
    const ignored = await sweep(base, { processes: [], ignore: ["swc"] });
    expect(ignored.allTargets).toEqual([]);
    const recent = await sweep(base, { processes: [], days: 30 });
    expect(recent.projects).toEqual([]);
  });

  it("rejects a missing folder", async () => {
    await expect(sweep("/missing/here", { processes: [] })).rejects.toThrow(
      "not a readable directory",
    );
  });
});

describe("orphaned caches", () => {
  async function orphans(root: string, manifest: object): Promise<number> {
    await write(root, "package.json", JSON.stringify(manifest));
    const { targets, context } = await detect(root);
    return (await detectOrphanedCaches(targets, context)).length;
  }

  it("accepts tools used through a host, a script or an installed package", async () => {
    const root = await project([".vite/entry"]);
    await write(root, ".git/HEAD");
    await rm(join(root, ".git"), { recursive: true });
    expect(await orphans(root, {})).toBe(1);
    expect(await orphans(root, { dependencies: { astro: "5" } })).toBe(0);
    expect(await orphans(root, { scripts: { dev: "vite --host" } })).toBe(0);
    expect(await orphans(root, { optionalDependencies: { vite: "7" } })).toBe(
      0,
    );
    await write(root, "node_modules/vite/package.json");
    expect(await orphans(root, {})).toBe(0);
  });

  it("looks at the workspace root", async () => {
    const root = await temporary();
    await write(root, "package.json", '{"devDependencies":{"turbo":"2"}}');
    await write(root, "apps/web/.turbo/entry");
    expect(await orphans(join(root, "apps", "web"), {})).toBe(0);
  });
});

describe("options", () => {
  const resolved = (argv: string[], config = {}) =>
    resolveArgs(parseCliArgs(argv), config);

  it("lets --safe win over force", () => {
    expect(
      resolved(["clean", "--safe", "--yes"], { force: true }).allowRebuild,
    ).toBe(false);
    expect(resolved(["clean"], { force: true })).toMatchObject({
      allowRebuild: true,
      allowActive: false,
    });
    expect(resolved(["clean", "--force"], { safe: true })).toMatchObject({
      allowRebuild: true,
      allowActive: true,
    });
  });

  it("applies configured dry runs to every cleanup command", () => {
    for (const argv of [
      ["clean", "--safe", "--yes"],
      ["reclaim", "1gb", "--yes"],
      ["orphaned", "--yes"],
      ["clean", "--docker", "--yes"],
      ["sweep"],
    ]) {
      expect(resolved(argv, { dryRun: true }).dryRun).toBe(true);
    }
    expect(resolved(["list"], { dryRun: true }).dryRun).toBe(false);
  });

  it("uses JSON from config only when nothing needs a prompt", () => {
    expect(resolved(["list"], { json: true }).json).toBe(true);
    expect(resolved(["clean"], { json: true }).json).toBe(false);
    expect(resolved(["sweep"], { json: true }).json).toBe(false);
    expect(resolved(["clean", "--safe", "--yes"], { json: true }).json).toBe(
      true,
    );
  });

  it("fills limits and ages from config", () => {
    const config = { limit: 3, days: 9 };
    expect(resolved(["largest"], config).limit).toBe(3);
    expect(resolved(["old"], config).days).toBe(9);
    expect(resolved(["old", "--days", "2"], config).days).toBe(2);
    expect(resolved(["list"], config).limit).toBeUndefined();
  });

  it("keeps list --orphaned read-only and order independent", () => {
    expect(parseCliArgs(["list", "--orphaned"])).toMatchObject({
      command: "orphaned",
      dryRun: true,
    });
    expect(() => parseCliArgs(["list", "--orphaned", "--yes"])).toThrow(
      "list does not accept cleanup flags",
    );
    expect(parseCliArgs(["--orphaned", "clean"]).command).toBe("orphaned");
    expect(() => parseCliArgs(["sweep", "--orphaned"])).toThrow(
      "only valid with list or clean",
    );
  });

  it("rejects options a command would silently ignore", () => {
    expect(() => parseCliArgs(["sweep", "--yes"])).toThrow(
      "does not accept --yes",
    );
    for (const argv of [["sweep"], ["reclaim", "1gb"], ["orphaned"]]) {
      expect(() => parseCliArgs([...argv, "--global"])).toThrow(
        "project caches only",
      );
    }
  });

  it("excludes rebuildable caches from a safe reclaim", async () => {
    const root = await project([".yarn/cache/entry"]);
    const { targets } = await detect(root);
    expect(selectReclaimCandidates(targets, 1)).toHaveLength(1);
    expect(selectReclaimCandidates(targets, 1, { safeOnly: true })).toEqual([]);
  });
});

describe("Docker output", () => {
  it("reads decimal units and the build cache row", () => {
    const output = [
      '{"Type":"Images","Size":"9GB","Reclaimable":"9GB (100%)"}',
      '{"Type":"Build Cache","Size":"8.4GB","Reclaimable":"6.7GB (79%)"}',
    ].join("\n");
    expect(parseDockerUsage(output)).toEqual({
      buildCacheSize: 8_400_000_000,
      buildCacheReclaimable: 6_700_000_000,
    });
    expect(parseDockerUsage("nonsense")).toBeUndefined();
  });

  it("reads both prune summaries", () => {
    expect(parseReclaimedBytes("abc\n\nTotal reclaimed space: 1.5kB\n")).toBe(
      1500,
    );
    expect(parseReclaimedBytes("ID  SIZE\nTotal:\t2.5GB\n")).toBe(
      2_500_000_000,
    );
    expect(parseReclaimedBytes("")).toBe(0);
  });
});

describe("terminal output", () => {
  it("removes control characters from project data", () => {
    expect(printable("a\u001b[31mb\u202ec")).toBe("a\uFFFD[31mb\uFFFDc");
  });
});

describe("config file", () => {
  it.skipIf(isWindows)("keeps permissions and symlinks", async () => {
    const root = await project();
    const path = await saveConfig(root, {});
    expect((await stat(path)).mode & 0o044).toBe(0o044);
    const shared = await temporary();
    await write(shared, "config.json", "{}");
    await chmod(join(shared, "config.json"), 0o640);
    await rm(path);
    await symlink(join(shared, "config.json"), path);
    await saveConfig(root, { days: 3 });
    expect((await lstat(path)).isSymbolicLink()).toBe(true);
    expect((await stat(path)).mode & 0o777).toBe(0o640);
    expect(await readFile(path, "utf8")).toContain('"days": 3');
  });
});

describe("offline updates", () => {
  it("waits before asking an unreachable registry again", async () => {
    const cacheDirectory = await temporary();
    const fetcher = vi.fn(() => Promise.reject(new Error("offline")));
    const check = (now: number) =>
      checkForUpdate("0.1.0", { cacheDirectory, fetcher, now });
    await check(1_000);
    await check(2_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await check(1_000 + FAILURE_BACKOFF_MS);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not claim to be up to date when the check failed", async () => {
    const result = await checkUpdateManually("0.1.0", {
      cacheDirectory: await temporary(),
      fetcher: () => Promise.reject(new Error("offline")),
    });
    expect(result).toMatchObject({ failed: true, updateAvailable: false });
  });
});

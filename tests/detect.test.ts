import { execFile } from "node:child_process";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

const isWindows = process.platform === "win32";

import { detectCaches } from "../src/detect";
import { findTrackedByGit, isTrackedByGit } from "../src/project/git";
import { findProjectRoot } from "../src/project/root";

const execFileAsync = promisify(execFile);

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "nukecache-detect-"));
  await writeFile(join(root, "package.json"), '{"name":"fixture"}');
  return root;
}

describe("project detection", () => {
  it("finds project root from a nested directory", async () => {
    const root = await project();
    const nested = join(root, "packages", "app");
    await mkdir(nested, { recursive: true });
    expect(await findProjectRoot(nested)).toBe(root);
  });

  it("detects supported caches and removes nested overlaps", async () => {
    const root = await project();
    await mkdir(join(root, ".next", "cache"), { recursive: true });
    await writeFile(join(root, ".next", "cache", "data.bin"), "next-cache");
    await mkdir(join(root, "node_modules", ".cache", "turbo"), {
      recursive: true,
    });
    await writeFile(
      join(root, "node_modules", ".cache", "turbo", "entry"),
      "turbo-cache",
    );
    await mkdir(join(root, "node_modules", ".vite"), { recursive: true });
    await writeFile(join(root, "node_modules", ".vite", "entry"), "vite-cache");
    await writeFile(join(root, "tsconfig.tsbuildinfo"), "typescript-cache");

    const result = await detectCaches({ processes: [], cwd: root });
    const paths = result.targets.map((target) => target.path);

    expect(paths).toContain(".next/cache");
    expect(paths).toContain("node_modules/.cache");
    expect(paths).not.toContain("node_modules/.cache/turbo");
    expect(paths).toContain("node_modules/.vite");
    expect(paths).toContain("tsconfig.tsbuildinfo");
    expect(result.targets.every((target) => target.size > 0)).toBe(true);
  });

  it("loads custom config, includes paths, and applies ignore rules", async () => {
    const root = await project();
    await mkdir(join(root, ".custom-cache"));
    await mkdir(join(root, ".manual-cache"));
    await writeFile(
      join(root, "nukecache.config.json"),
      JSON.stringify({
        ignore: ["custom-tool"],
        include: [".manual-cache"],
        custom: [
          { id: "custom-tool", name: "Custom Tool", paths: [".custom-cache"] },
        ],
      }),
    );

    const result = await detectCaches({ processes: [], cwd: root });
    expect(result.targets.map((target) => target.path)).toEqual([
      ".manual-cache",
    ]);
  });

  it("rejects custom paths escaping the project", async () => {
    const root = await project();
    await expect(
      detectCaches({
        processes: [],
        cwd: root,
        config: { include: ["../outside"] },
      }),
    ).rejects.toThrow("escapes project boundary");
  });

  it.skipIf(isWindows)(
    "does not follow symlink directories while searching TypeScript caches",
    async () => {
      const root = await project();
      const outside = await mkdtemp(join(tmpdir(), "nukecache-outside-"));
      await writeFile(join(outside, "outside.tsbuildinfo"), "outside");
      await symlink(outside, join(root, "linked"));

      const result = await detectCaches({ processes: [], cwd: root });
      expect(result.targets).toHaveLength(0);
    },
  );

  it("detects additional build and test tool caches", async () => {
    const root = await project();
    for (const path of [
      ".nx/cache",
      ".parcel-cache",
      ".jest-cache",
      ".vitest",
      ".babel-cache",
      ".swc",
    ]) {
      await mkdir(join(root, path), { recursive: true });
      await writeFile(join(root, path, "entry"), path);
    }

    const result = await detectCaches({ processes: [], cwd: root });
    expect(result.targets.map((target) => target.tool)).toEqual(
      expect.arrayContaining([
        "nx",
        "parcel",
        "jest",
        "vitest",
        "babel",
        "swc",
      ]),
    );
  });

  it("supports global and all scope options with package manager filters", async () => {
    const root = await project();
    const result = await detectCaches({
      processes: [],
      cwd: root,
      scope: "global",
      packageManagers: ["pnpm"],
    });

    expect(result.context.root).toBe(root);
    expect(result.packageManagers).toEqual(["pnpm"]);
    expect(result.targets.every((t) => t.scope === "global")).toBe(true);
  });

  it("checks all Git-tracked cache paths in one batch", async () => {
    const root = await project();
    const trackedDirectory = join(root, ".tracked-cache");
    const trackedFile = join(root, "tracked.tsbuildinfo");
    const untrackedFile = join(root, "untracked.tsbuildinfo");
    await mkdir(trackedDirectory);
    await writeFile(join(trackedDirectory, "entry"), "tracked");
    await writeFile(trackedFile, "tracked");
    await writeFile(untrackedFile, "untracked");
    await execFileAsync("git", ["init", "--quiet", root]);
    await execFileAsync("git", [
      "-C",
      root,
      "add",
      ".tracked-cache/entry",
      "tracked.tsbuildinfo",
    ]);

    const tracked = await findTrackedByGit(root, [
      trackedDirectory,
      trackedFile,
      untrackedFile,
    ]);

    expect(tracked).toEqual(new Set([trackedDirectory, trackedFile]));
    await expect(isTrackedByGit(root, trackedFile)).resolves.toBe(true);
    await expect(isTrackedByGit(root, untrackedFile)).resolves.toBe(false);
  });
});

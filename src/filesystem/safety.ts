import { lstat, realpath } from "node:fs/promises";
import { dirname, join, parse, relative, resolve, sep } from "node:path";

import { pathExists } from "./exists";
import { canonicalPath, isStrictlyWithin, isWithin } from "./paths";

const PROTECTED_NAMES = new Set([
  ".aws",
  ".git",
  ".github",
  ".gnupg",
  ".hg",
  ".npmrc",
  ".ssh",
  ".svn",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
]);

const PROTECTED_SOURCE_NAMES = new Set([
  "app",
  "components",
  "data",
  "pages",
  "public",
  "src",
]);

const PROTECTED_AS_TARGET = new Set(["lib", "node_modules"]);

export async function assertSafeProjectTarget(
  projectRoot: string,
  targetPath: string,
): Promise<void> {
  const root = resolve(projectRoot);
  const target = resolve(targetPath);

  if (target === parse(target).root || !isStrictlyWithin(root, target)) {
    throw new Error(`Unsafe cleanup path outside project boundary: ${target}`);
  }

  const relativePath = relative(root, target);
  assertUnprotected(relativePath, isBuildInfo(target));

  const rootRealPath = await realpath(root);
  const details = await lstat(target);
  if (!details.isSymbolicLink()) {
    if (!isWithin(rootRealPath, await realpath(target))) {
      throw new Error(`Target resolves outside project boundary: ${target}`);
    }
  }
  if (!isWithin(rootRealPath, await realpath(dirname(target)))) {
    throw new Error(
      `Target parent resolves outside project boundary: ${target}`,
    );
  }

  const canonicalRelativePath = relative(
    rootRealPath,
    await canonicalPath(target),
  );
  assertUnprotected(
    canonicalRelativePath,
    details.isFile() && isBuildInfo(target),
  );

  if (details.isDirectory() && (await pathExists(join(target, ".git")))) {
    throw new Error(
      `Protected project path cannot be removed: ${relativePath} is a Git repository`,
    );
  }
}

function assertUnprotected(
  relativePath: string,
  allowSourceParents: boolean,
): void {
  const parts = relativePath.split(sep).map((part) => part.toLowerCase());
  const name = parts.at(-1) ?? "";
  if (
    parts.some(
      (part) =>
        PROTECTED_NAMES.has(part) ||
        part === ".env" ||
        part.startsWith(".env.") ||
        (!allowSourceParents && PROTECTED_SOURCE_NAMES.has(part)),
    ) ||
    PROTECTED_AS_TARGET.has(name) ||
    isDatabaseFile(name)
  ) {
    throw new Error(
      `Protected project path cannot be removed: ${relativePath}`,
    );
  }
}

function isBuildInfo(path: string): boolean {
  return path.toLowerCase().endsWith(".tsbuildinfo");
}

function isDatabaseFile(name: string): boolean {
  return /\.(?:db|sqlite|sqlite3)$/u.test(name);
}

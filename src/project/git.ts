import { access, realpath } from "node:fs/promises";
import { dirname, parse, relative, resolve, sep } from "node:path";

import { isAbsentError } from "../filesystem/exists";
import { canonicalPath, isWithin } from "../filesystem/paths";
import { execFileAsync } from "../process/command";

const CASE_INSENSITIVE =
  process.platform === "darwin" || process.platform === "win32";
const PATHSPEC_MAGIC = CASE_INSENSITIVE ? ":(literal,icase)" : ":(literal)";

const REPOSITORY_OVERRIDES = [
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_GLOB_PATHSPECS",
  "GIT_ICASE_PATHSPECS",
  "GIT_INDEX_FILE",
  "GIT_LITERAL_PATHSPECS",
  "GIT_NAMESPACE",
  "GIT_NOGLOB_PATHSPECS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_WORK_TREE",
];

export async function isTrackedByGit(
  root: string,
  path: string,
): Promise<boolean> {
  return (await findTrackedByGit(root, [path])).has(path);
}

export async function findTrackedByGit(
  root: string,
  paths: readonly string[],
): Promise<Set<string>> {
  const tracked = new Set<string>();
  if (paths.length === 0 || !(await hasGitBoundary(root))) return tracked;

  const realRoot = await realpath(root);
  const entries = (
    await Promise.all(
      paths.map(async (path) => ({
        path,
        gitPath: await toGitPath(root, realRoot, path),
      })),
    )
  ).filter(
    (entry): entry is { path: string; gitPath: string } =>
      entry.gitPath !== undefined,
  );
  if (entries.length === 0) return tracked;

  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "-C",
        realRoot,
        "ls-files",
        "--cached",
        "-z",
        "--",
        ...entries.map(({ gitPath }) => `${PATHSPEC_MAGIC}${gitPath}`),
      ],
      {
        encoding: "utf8",
        env: repositoryEnvironment(),
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      },
    ));
  } catch (error) {
    throw new Error(`Git tracking check failed${failureDetail(error)}`, {
      cause: error,
    });
  }

  const files = stdout.split("\0").filter(Boolean).map(comparable);
  for (const { path, gitPath } of entries) {
    const expected = comparable(gitPath);
    if (
      files.some((file) => file === expected || file.startsWith(`${expected}/`))
    ) {
      tracked.add(path);
    }
  }
  return tracked;
}

async function toGitPath(
  root: string,
  realRoot: string,
  path: string,
): Promise<string | undefined> {
  let relativePath: string;
  try {
    const canonical = await canonicalPath(path);
    if (!isWithin(realRoot, canonical)) return undefined;
    relativePath = relative(realRoot, canonical);
  } catch (error) {
    if (!isAbsentError(error)) throw error;
    relativePath = relative(root, path);
  }
  return relativePath === "" ? undefined : relativePath.split(sep).join("/");
}

function comparable(path: string): string {
  const normalized = path.normalize("NFC");
  return CASE_INSENSITIVE ? normalized.toLowerCase() : normalized;
}

function repositoryEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const name of REPOSITORY_OVERRIDES) delete environment[name];
  return environment;
}

function failureDetail(error: unknown): string {
  const stderr = (error as { stderr?: unknown }).stderr;
  const firstLine =
    typeof stderr === "string" ? stderr.trim().split("\n")[0] : undefined;
  return firstLine ? `: ${firstLine}` : "";
}

async function hasGitBoundary(start: string): Promise<boolean> {
  let current = resolve(start);
  const filesystemRoot = parse(current).root;
  while (true) {
    try {
      await access(resolve(current, ".git"));
      return true;
    } catch {
      if (current === filesystemRoot) return false;
      current = dirname(current);
    }
  }
}

# Changelog

## 0.7.0

Safety:

- Keep ignored caches. A shared folder such as `node_modules/.cache` is left out when it contains an ignored cache, and `--ignore` now works with `sweep`, `reclaim`, and `orphaned`.
- Apply `dryRun` from the config file to `reclaim`, `orphaned`, `sweep`, and Docker cleanup, not only `clean`.
- Let `--safe` win over `force` in the config file, and keep `force` in the config file from clearing caches that are in use.
- Stop when `--cwd` or the `sweep` folder does not exist, instead of using a parent project or reporting nothing.
- Recognize Git-tracked files reached through symlinks or written with different capitals, and ignore `GIT_DIR` and similar variables set by Git hooks.
- Never run a repository's `core.fsmonitor` hook while checking tracked files.
- Use the strictest safety level when cache definitions overlap, and give every target a unique ID.
- Protect `.npmrc`, `.ssh`, `.aws`, `.gnupg`, `.github`, `lib`, `node_modules`, and nested Git repositories from custom cache paths.
- Remove control characters from project data before printing it.
- Quote arguments for Windows shells and refuse unsafe ones.
- `list --orphaned` is read-only. `clean --docker --force` asks for confirmation unless `--yes` is used.

Fixes:

- Match running tools to the project they run in, so a dev server elsewhere, or a script such as `nkc clean && next build`, no longer blocks cleanup. `sweep` now skips caches in use.
- Read running processes from `/proc` on Linux and PowerShell on Windows.
- `sweep` finds packages inside monorepos, reads each project's config, filters `--json` output by age, and reports projects it could not read.
- Base cache age on the newest file inside the cache, not on the folder date.
- `reclaim --json --yes` and `orphaned --json --yes` now clean and print the result. Without `--yes` they only list.
- `orphaned` checks workspace roots, installed packages, scripts, and frameworks that bundle the tool.
- Read Docker sizes in decimal units and support the current `docker builder prune` summary.
- `check-update` reports a failed check and exits with code 1 instead of saying the version is current.
- Continue when a cache path is a file, is unreadable, or disappears during cleanup. Clear `.tsbuildinfo` files stored under source folders.
- Keep the permissions and symlink of an existing config file.
- Reject options that had no effect: `sweep --yes`, and `--global` with `sweep`, `reclaim`, or `orphaned`.

Performance and maintenance:

- Scan a limited number of projects at once during `sweep` and list processes once per run, while cache sizes are measured.
- Skip the search for `.tsbuildinfo` files when run from the home folder.
- Wait 30 minutes after a failed update check, and skip automatic checks in CI.
- Require Node.js 20.12 or newer, as `@clack/prompts` already did.
- Run releases only for commits pushed to `main` in this repository, and test on Linux, macOS, and Windows.

## 0.6.0

- Remove programmatic API (`src/index.ts`, CJS/ESM library exports, type declarations). CLI-only distribution.
- Drop `main`, `module`, `types`, and `exports` fields from `package.json`. Build produces only `dist/cli.js`.
- Fix Windows command execution: replace `resolveExecutable` wrapper with `shell: true` on Win32 in `runCommand` and `installUpdate`.
- Fix `installUpdate` to pass `shell: process.platform === "win32"` to `spawn` instead of resolving `npm.cmd` manually.
- Export `installUpdate` from public API (was missing).
- Restrict CI workflow triggers to `main` branch for both `push` and `pull_request` events.
- Expand test coverage for cleanup, detection, and safety-matrix edge cases.
- Add `sweep <dir>` command: walk a directory tree, find all project roots, detect caches per project, display a sorted table with project, cache path, size, and age. Supports `--days`/`--min-age` to filter by cache age, `--dry-run`, `--json`, and interactive multi-select cleanup.
- Add `reclaim <size>` command: parse a human-readable size target (e.g. `5gb`, `500mb`), auto-select the safest candidates (safe → oldest → largest) until the target is met, display a plan, and confirm before deleting. Supports `--dry-run`, `--yes`, and `--json`.
- Add runtime active-process protection: automatically scan running dev servers (`next dev`, `vite`, `turbo`, `jest --watch`, `vitest`, `playwright`, `cypress`); skip active caches with PID indicator unless `--force` is used.
- Add `orphaned` command and `--orphaned` flag: detect caches whose tools, dependencies, or configuration files no longer exist in the project; preview with `--dry-run` or clear interactively.
- Add Docker build cache support (`nkc list --docker`, `nkc clean --docker`): inspect build cache size with `docker system df` and prune safely with `docker builder prune`.

## 0.5.0

- Support configuration aliases (`nkc.config.json`, `ncache.config.json`) alongside `nukecache.config.json`.
- Add JSON Schema hosted at `https://nukecache.js.org/schema.json` with strict validation.
- Detect multiple config file collisions, providing interactive deletion options to avoid ambiguous behavior.
- Expand project configuration with `defaultScope`, `dryRun`, `safe`, `force`, `json`, `packageManagers`, `days`, `limit`, and `noUpdateCheck` options.
- Add `--check-update` CLI option and `check-update` command with 60s cooldown rate limiting.
- Add rich project overview header (`formatProjectSummary`) before interactive cache selection.
- Add cache safety hints directly in interactive multiselect options.
- Standardize friendly exit thanks message on all successful commands, cancellations, and errors.
- Shorten update check interval to 6 hours for faster release discovery.

## 0.4.0

- Add `nkc` and `ncache` command shortcuts (aliases) for `nukecache` in `package.json`.
- Add `config` inspection and atomic updates, plus nearby command suggestions with structured CLI errors.
- Add a complete Clack configuration workflow.

## 0.3.0

- Add automatic update checks with cached registry results, interactive update choices, release ignoring, and automation opt-outs.
- Add `largest`, `old`, and `explain` inspection commands with JSON output and cache timestamps.
- Make cache scans faster with bounded concurrent filesystem traversal, batched Git checks, and lower-overhead root detection.
- Fix Bun cache detection and cleanup outside package directories, including home-directory scans.
- Keep package-manager caches global under home-like roots and remove project-local Yarn caches through guarded filesystem cleanup.
- Add 250+ unit, integration, security, compatibility, argument, output, and semantic-version tests.

## 0.2.0

- Add explicit global cache inspection and native cleanup for npm, pnpm, Yarn, and Bun.
- Detect package managers from manifest metadata and lockfiles, with manager-specific commands and non-fatal detection warnings.
- Add Nx, Parcel, Angular CLI, Jest, Vitest, Playwright, Cypress, Babel, SWC, and Yarn project-cache detection.
- Separate project and global output, protect global cleanup behind explicit flags and confirmation, and report actual post-cleanup bytes freed.
- Harden cleanup against Git inspection failures, concurrent cache changes, environment files, additional lockfiles, and database files.

## 0.1.0

- Add Next.js, Vite, Turborepo, TypeScript, ESLint, and generic project-cache detectors.
- Add exact size calculation, interactive selection, dry runs, JSON output, and cleanup summaries.
- Add Git tracking checks, project-boundary enforcement, symlink protection, protected-path guards, and post-delete verification.
- Add custom project configuration and public programmatic API.
- Add CI-gated GitHub releases with compact changelog notes.

<div align="center">

<img src="https://raw.githubusercontent.com/kiron0/nukecache/main/images/icon.png" alt="" width="96" height="96">

# nukecache

Finds the caches your build tools leave behind, shows how much space they take, and clears only what the tools can make again. Your code stays.

[Website](https://nukecache.js.org) · [Docs](https://nukecache.js.org/docs/quick-start) · [Try it in the browser](https://nukecache.js.org/docs/playground)

</div>

## Choose what goes

Run it in a project and pick from the list. Safe caches are already selected, and nothing is deleted until you confirm the plan.

<img src="https://raw.githubusercontent.com/kiron0/nukecache/main/images/choose.png" alt="nukecache lists five caches in a project, from 412 MB to 3 MB, all selected" width="800">

## Clean up projects you forgot

`sweep` finds old caches in every project under one folder, including packages inside monorepos.

<img src="https://raw.githubusercontent.com/kiron0/nukecache/main/images/sweep.png" alt="nukecache sweep lists seven caches in five projects, 3.4 GB in total, with the size and age of each" width="800">

## Get back the space you need

Say how much. `reclaim` picks safe caches first, then the oldest, and stops when there is enough.

<img src="https://raw.githubusercontent.com/kiron0/nukecache/main/images/reclaim.png" alt="nukecache reclaim 200mb picks two caches that add up to 224 MB" width="800">

## And the rest

| Feature                 | Details                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------ |
| **Protects your work**  | Refuses source folders, `.env` files, lockfiles, anything Git tracks, and anything outside the project |
| **Skips caches in use** | A dev server running in the project keeps its cache, and you see its process ID                        |
| **Orphaned caches**     | Finds caches of tools the project no longer uses                                                       |
| **Package managers**    | Clears npm, pnpm, Yarn and Bun caches with their own commands, only when you ask                       |
| **Docker**              | Shows and prunes the build cache. Images and containers are not touched                                |
| **Your own caches**     | Add folders, names and safety levels in a config file                                                  |
| **Scripts**             | JSON output and exit codes                                                                             |

Works with Next.js, Vite, Turborepo, TypeScript, ESLint, Nx, Parcel, Angular CLI, Vitest, Jest, Babel, SWC, Playwright, Cypress and Yarn.

The only thing it sends is a request to the npm registry for its latest version, at most once every six hours. You can turn that off.

## Quick start

```bash
npx nukecache --dry-run
```

This shows what would be cleared and deletes nothing. To keep the command around:

```bash
npm install -g nukecache
```

`nkc` and `ncache` are short names for the same command. You need Node.js 20.12 or newer.

## Commands

| Command                        | What it does                                      |
| ------------------------------ | ------------------------------------------------- |
| `nukecache`                    | Choose caches to clear, then confirm              |
| `nukecache --dry-run`          | Show the plan and delete nothing                  |
| `nukecache clean --safe --yes` | Clear every safe cache without asking             |
| `nukecache list`               | Every cache, its size, and what clearing it means |
| `nukecache largest`            | The biggest first                                 |
| `nukecache old --days 30`      | Caches unchanged for 30 days                      |
| `nukecache explain <name>`     | One cache in detail                               |
| `nukecache sweep <folder>`     | Caches in every project under a folder            |
| `nukecache reclaim 5gb`        | Free a given amount of space                      |
| `nukecache orphaned`           | Caches whose tool is gone                         |
| `nukecache npm`                | One package manager's cache                       |
| `nukecache clean --docker`     | Docker's build cache                              |
| `nukecache config`             | Change the project's settings                     |

Add `--ignore <name>` to leave a cache out. [All options](https://nukecache.js.org/docs/cli#options)

## Settings

Put these in `nukecache.config.json`, or use `nukecache config`.

| Setting         | Default | Purpose                                                 |
| --------------- | ------- | ------------------------------------------------------- |
| `ignore`        | `[]`    | Caches to leave alone, by ID, tool or path              |
| `include`       | `[]`    | More cache folders in the project                       |
| `custom`        | `[]`    | Cache folders with a name and safety level              |
| `dryRun`        | `false` | Always preview, never delete                            |
| `safe`          | `false` | Only clear caches marked safe                           |
| `force`         | `false` | Also offer caches that may need a download to come back |
| `days`          | `30`    | Age used by `old`                                       |
| `noUpdateCheck` | `false` | Do not check for new versions                           |

[All settings](https://nukecache.js.org/docs/configuration#options)

## Before you rely on it

- Cleared caches do not go to the trash. Your tools make them again the next time they run, so that run is slower.
- A folder you add to the settings counts as safe unless you give it another level.
- Outside a Git repository, nukecache cannot tell whether you meant to keep a file.
- `--force` also clears caches that are in use.

## Links

[Website](https://nukecache.js.org) · [What stays safe](https://nukecache.js.org/docs/safety-model) · [Report a bug](https://github.com/kiron0/nukecache/issues) · [Changelog](https://github.com/kiron0/nukecache/blob/main/CHANGELOG.md) · [MIT license](https://github.com/kiron0/nukecache/blob/main/LICENSE)

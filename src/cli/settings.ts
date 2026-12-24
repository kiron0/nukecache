import type { NukecacheConfig } from "../types";
import type { CliArgs } from "./args";

export interface ResolvedArgs extends CliArgs {
  allowActive: boolean;
  allowRebuild: boolean;
}

const CLEANUP_COMMANDS = new Set(["clean", "orphaned", "reclaim"]);

export function resolveArgs(
  args: CliArgs,
  config: NukecacheConfig,
): ResolvedArgs {
  const cleanup = CLEANUP_COMMANDS.has(args.command);
  const explicitTier = args.safe || args.force;
  const safe = args.safe || (cleanup && !explicitTier && config.safe === true);
  const force =
    args.force || (cleanup && !explicitTier && config.force === true);
  const dryRun =
    args.dryRun ||
    ((cleanup || args.command === "sweep") && config.dryRun === true);
  const interactiveCleanup =
    args.command === "sweep" || (cleanup && !args.yes && !dryRun);
  const limit =
    args.limit ?? (args.command === "largest" ? config.limit : undefined);
  const days = args.days ?? (args.command === "old" ? config.days : undefined);

  return {
    ...args,
    safe,
    force,
    dryRun,
    json: args.json || (config.json === true && !interactiveCleanup),
    allowActive: args.force,
    allowRebuild: force && !safe,
    ...(limit === undefined ? {} : { limit }),
    ...(days === undefined ? {} : { days }),
  };
}

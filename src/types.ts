import type { ToolProcess } from "./process/active";

export type CacheScope = "project" | "global";
export type DetectionScope = CacheScope | "all";
export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";
export type CacheSafety =
  "safe" | "rebuild" | "reinstall" | "global" | "dangerous";

export interface NativeCleanupCommand {
  kind: "command";
  command: PackageManager;
  args: string[];
  cwd: string;
}

export interface ProjectContext {
  cwd: string;
  root: string;
  packageJson?: Record<string, unknown>;
  nestedRoots?: ReadonlySet<string>;
}

export interface CacheCandidate {
  id: string;
  name: string;
  path: string;
  scope: CacheScope;
  safety: CacheSafety;
  tool: string;
  description: string;
  consequences: string[];
  cleanup?: NativeCleanupCommand;
}

export interface CacheTarget extends CacheCandidate {
  absolutePath: string;
  createdAt: number;
  size: number;
  modifiedAt: number;
  trackedByGit: boolean;
  symlink: boolean;
  exists: true;
  activeProcess?: { pid: number; command: string };
  unsafeReason?: string;
}

export interface CacheDetector {
  id: string;
  name: string;
  detect(context: ProjectContext): Promise<CacheCandidate[]>;
}

export interface CustomCacheDefinition {
  id?: string;
  name: string;
  paths: string[];
  safety?: CacheSafety;
  description?: string;
  consequences?: string[];
}

export interface NukecacheConfig {
  $schema?: string;
  ignore?: string[];
  include?: string[];
  custom?: CustomCacheDefinition[];
  defaultScope?: DetectionScope;
  showGlobal?: boolean;
  dryRun?: boolean;
  safe?: boolean;
  packageManagers?: PackageManager[];
  force?: boolean;
  json?: boolean;
  days?: number;
  limit?: number;
  noUpdateCheck?: boolean;
}

export interface DetectOptions {
  cwd?: string;
  ignore?: string[];
  config?: NukecacheConfig;
  scope?: DetectionScope;
  packageManagers?: PackageManager[];
  nestedRoots?: ReadonlySet<string>;
  processes?: readonly ToolProcess[];
}

export interface DetectionWarning {
  tool: string;
  message: string;
}

export interface DetectionResult {
  context: ProjectContext;
  config: NukecacheConfig;
  targets: CacheTarget[];
  packageManagers: PackageManager[];
  warnings: DetectionWarning[];
}

export interface CleanupPlanItem {
  target: CacheTarget;
  action: "remove" | "skip";
  reason?: string;
}

export interface CleanupPlan {
  root: string;
  items: CleanupPlanItem[];
  estimatedBytes: number;
}

export interface CleanupResultItem {
  id: string;
  path: string;
  bytesFreed: number;
}

export interface CleanupFailure {
  id: string;
  path: string;
  error: string;
}

export interface CleanupResult {
  removed: CleanupResultItem[];
  skipped: Array<{ id: string; path: string; reason: string }>;
  failed: CleanupFailure[];
  bytesFreed: number;
}

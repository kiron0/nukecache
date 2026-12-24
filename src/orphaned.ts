import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { pathExists } from "./filesystem/exists";
import { createProjectContext } from "./project/root";
import type { CacheTarget, ProjectContext } from "./types";

interface OrphanRule {
  tool: string;
  deps: string[];
  hosts?: string[];
  configs: string[];
}

const SCRIPT_EXTENSIONS = ["js", "mjs", "cjs", "ts", "mts", "cts"];

function scriptConfigs(name: string): string[] {
  return SCRIPT_EXTENSIONS.map((extension) => `${name}.${extension}`);
}

const ORPHAN_RULES: OrphanRule[] = [
  { tool: "next", deps: ["next"], configs: scriptConfigs("next.config") },
  {
    tool: "vite",
    deps: ["vite"],
    hosts: [
      "@react-router/dev",
      "@remix-run/dev",
      "@storybook/",
      "@sveltejs/kit",
      "astro",
      "electron-vite",
      "nuxt",
      "storybook",
    ],
    configs: scriptConfigs("vite.config"),
  },
  { tool: "turbo", deps: ["turbo"], configs: ["turbo.json", "turbo.jsonc"] },
  {
    tool: "jest",
    deps: ["jest"],
    hosts: ["react-scripts"],
    configs: [...scriptConfigs("jest.config"), "jest.config.json"],
  },
  {
    tool: "vitest",
    deps: ["vitest"],
    configs: scriptConfigs("vitest.config"),
  },
  {
    tool: "playwright",
    deps: ["playwright"],
    configs: scriptConfigs("playwright.config"),
  },
  {
    tool: "cypress",
    deps: ["cypress"],
    configs: scriptConfigs("cypress.config"),
  },
  { tool: "nx", deps: ["nx"], hosts: ["@nx/"], configs: ["nx.json"] },
  { tool: "parcel", deps: ["parcel"], configs: [".parcelrc"] },
  {
    tool: "angular",
    deps: ["@angular/core", "@angular/cli"],
    configs: ["angular.json"],
  },
  {
    tool: "babel",
    deps: ["@babel/core", "babel-loader"],
    hosts: ["@babel/", "babel-", "react-scripts", "gatsby", "react-native"],
    configs: [
      ...scriptConfigs("babel.config"),
      "babel.config.json",
      ".babelrc",
      ".babelrc.json",
      ".babelrc.js",
    ],
  },
  {
    tool: "swc",
    deps: ["@swc/core", "@swc/cli"],
    hosts: ["next", "@swc/"],
    configs: [".swcrc"],
  },
  { tool: "yarn", deps: [], configs: ["yarn.lock", ".yarnrc.yml"] },
];

interface ProjectEvidence {
  root: string;
  dependencies: string[];
  scripts: string;
}

export interface OrphanedTarget {
  target: CacheTarget;
  reason: string;
}

export async function detectOrphanedCaches(
  targets: CacheTarget[],
  context: ProjectContext,
): Promise<OrphanedTarget[]> {
  const evidence = await collectEvidence(context);
  const orphaned: OrphanedTarget[] = [];

  for (const target of targets) {
    if (target.scope !== "project") continue;
    const rule = ORPHAN_RULES.find(({ tool }) => tool === target.tool);
    if (!rule || (await isToolPresent(rule, evidence))) continue;
    orphaned.push({
      target,
      reason: `${target.tool} no longer detected (checked: ${[...rule.deps, rule.configs[0]].join(", ")})`,
    });
  }

  return orphaned;
}

async function collectEvidence(
  context: ProjectContext,
): Promise<ProjectEvidence[]> {
  const evidence = [describeProject(context)];
  let current = context.root;
  while (
    dirname(current) !== current &&
    current !== homedir() &&
    !(await pathExists(join(current, ".git")))
  ) {
    current = dirname(current);
    const parent = await createProjectContext(current);
    if (parent.root === current) evidence.push(describeProject(parent));
  }
  return evidence;
}

function describeProject({
  root,
  packageJson,
}: ProjectContext): ProjectEvidence {
  return {
    root,
    dependencies: [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ].flatMap((field) => Object.keys(asRecord(packageJson?.[field]))),
    scripts: Object.values(asRecord(packageJson?.scripts))
      .filter((value) => typeof value === "string")
      .join(" "),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

async function isToolPresent(
  rule: OrphanRule,
  evidence: readonly ProjectEvidence[],
): Promise<boolean> {
  for (const { root, dependencies, scripts } of evidence) {
    if (
      dependencies.some(
        (name) =>
          rule.deps.some((dep) => name.includes(dep)) ||
          rule.hosts?.some((host) =>
            /[/-]$/u.test(host) ? name.startsWith(host) : name === host,
          ),
      ) ||
      new RegExp(`(?:^|[^\\w-])${rule.tool}(?:$|[^\\w-])`, "u").test(scripts)
    ) {
      return true;
    }
    const paths = [
      ...rule.configs,
      ...rule.deps.map((dep) => join("node_modules", dep)),
    ].map((path) => join(root, path));
    if ((await Promise.all(paths.map(pathExists))).some(Boolean)) return true;
  }
  return false;
}

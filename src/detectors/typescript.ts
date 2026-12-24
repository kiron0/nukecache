import { homedir } from "node:os";
import { parse, resolve } from "node:path";

import type { CacheDetector } from "../types";
import { candidate, findFiles, slug } from "./helpers";

export const typescriptDetector: CacheDetector = {
  id: "typescript",
  name: "TypeScript",
  async detect(context) {
    if (isMachineWideRoot(context.root)) return [];
    const paths = await findFiles(
      context.root,
      (name) => name.endsWith(".tsbuildinfo"),
      context.nestedRoots,
    );
    return paths.map((path) =>
      candidate(
        `typescript-${slug(path)}`,
        "TypeScript incremental cache",
        path,
        "typescript",
        "Incremental compiler state written by TypeScript.",
        ["Next TypeScript build performs a full compilation."],
      ),
    );
  },
};

function isMachineWideRoot(root: string): boolean {
  const path = resolve(root);
  return path === resolve(homedir()) || path === parse(path).root;
}

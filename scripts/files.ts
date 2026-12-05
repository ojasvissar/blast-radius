import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export function repoFiles(repo: string, root = "demo/repos"): Record<string, string> {
  const base = join(root, repo);
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
  return Object.fromEntries(walk(base).map((f) => [relative(base, f), readFileSync(f, "utf8")]));
}

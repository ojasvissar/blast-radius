import type { Occurrence } from "../../shared/contracts";

interface LockPackage {
  version?: string;
  dev?: boolean;
  dependencies?: Record<string, string | LockPackage>;
}
interface LockFile {
  lockfileVersion?: number;
  packages?: Record<string, LockPackage>;
  dependencies?: Record<string, LockPackage & { requires?: Record<string, string> }>;
}

export interface LockGraph {
  occurrences: Occurrence[];
  /** package name -> names of packages that depend on it */
  dependents: Record<string, string[]>;
}

function nameFromPath(path: string): string {
  const idx = path.lastIndexOf("node_modules/");
  return idx === -1 ? path : path.slice(idx + "node_modules/".length);
}

function addDependent(graph: LockGraph, dep: string, parent: string) {
  const list = (graph.dependents[dep] ??= []);
  if (!list.includes(parent)) list.push(parent);
}

/** Parses npm package-lock.json (lockfileVersion 1, 2 or 3). */
export function parsePackageLock(text: string, repo: string, lockfile = "package-lock.json"): LockGraph {
  const lock = JSON.parse(text) as LockFile;
  const graph: LockGraph = { occurrences: [], dependents: {} };
  const rootName = "(root)";

  if (lock.packages) {
    const root = lock.packages[""] as (LockPackage & { devDependencies?: Record<string, string> }) | undefined;
    const direct = new Set([...Object.keys(root?.dependencies ?? {}), ...Object.keys(root?.devDependencies ?? {})]);
    for (const dep of direct) addDependent(graph, dep, rootName);
    for (const [path, pkg] of Object.entries(lock.packages)) {
      if (!path || !pkg.version) continue;
      const name = nameFromPath(path);
      const nested = path.split("node_modules/").length > 2;
      graph.occurrences.push({ repo, lockfile, name, version: pkg.version, direct: !nested && direct.has(name), path });
      for (const dep of Object.keys(pkg.dependencies ?? {})) addDependent(graph, dep, name);
    }
    return graph;
  }

  const walk = (deps: LockFile["dependencies"], prefix: string, depth: number) => {
    for (const [name, pkg] of Object.entries(deps ?? {})) {
      const path = `${prefix}node_modules/${name}`;
      if (pkg.version) graph.occurrences.push({ repo, lockfile, name, version: pkg.version, direct: depth === 0, path });
      if (depth === 0) addDependent(graph, name, rootName);
      for (const dep of Object.keys(pkg.requires ?? {})) addDependent(graph, dep, name);
      walk(pkg.dependencies as LockFile["dependencies"], `${path}/`, depth + 1);
    }
  };
  walk(lock.dependencies, "", 0);
  return graph;
}

export function findPackage(graph: LockGraph, name: string): Occurrence[] {
  return graph.occurrences.filter((o) => o.name === name);
}

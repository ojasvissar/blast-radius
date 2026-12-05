import type { ScopeReport } from "../../shared/contracts";
import { parsePackageLock } from "../scanner/lockfile";
import type { RepoFiles } from "../scanner/scan";

export interface RiskEntry {
  repo: string;
  score: number;
  reasons: string[];
}

export interface NextTarget {
  package: string;
  dependsOnCompromised: boolean;
  repos: string[];
  reason: string;
}

/** Ranks repos by urgency and lists packages most likely to be hit next. */
export function assessRisk(scope: ScopeReport, repos: RepoFiles[]): { ranking: RiskEntry[]; nextTargets: NextTarget[] } {
  const ranking = scope.findings
    .map((f) => {
      const reasons: string[] = [];
      let score = 0;
      if (f.affected) (score += 40), reasons.push(`locks ${scope.package}@${f.versions.join("/")}`);
      if (f.direct) (score += 10), reasons.push("direct dependency");
      const bad = f.builds.filter((b) => b.verdict !== "clean");
      if (bad.length) (score += 20 * bad.length), reasons.push(`${bad.length} CI build(s) ran it`);
      if (f.exposedSecrets.length) (score += 25), reasons.push(`exposed ${f.exposedSecrets.join(", ")}`);
      return { repo: f.repo, score, reasons };
    })
    .sort((a, b) => b.score - a.score);

  const counts = new Map<string, { repos: Set<string>; dependsOnCompromised: boolean }>();
  for (const { repo, lockfile } of repos) {
    if (!lockfile) continue;
    let graph: ReturnType<typeof parsePackageLock>;
    try {
      graph = parsePackageLock(lockfile, repo);
    } catch {
      continue;
    }
    const parents = new Set(graph.dependents[scope.package] ?? []);
    for (const occ of graph.occurrences) {
      if (occ.name === scope.package) continue;
      const entry = counts.get(occ.name) ?? { repos: new Set(), dependsOnCompromised: false };
      entry.repos.add(repo);
      if (parents.has(occ.name)) entry.dependsOnCompromised = true;
      counts.set(occ.name, entry);
    }
  }
  const nextTargets = [...counts.entries()]
    .map(([pkg, e]) => ({
      package: pkg,
      dependsOnCompromised: e.dependsOnCompromised,
      repos: [...e.repos].sort(),
      reason: e.dependsOnCompromised
        ? `depends on ${scope.package}; a poisoned republish would spread through it`
        : `installed in ${e.repos.size} repos; same maintainer pool / blast radius`,
    }))
    .sort((a, b) => Number(b.dependsOnCompromised) - Number(a.dependsOnCompromised) || b.repos.length - a.repos.length)
    .slice(0, 3);
  return { ranking, nextTargets };
}

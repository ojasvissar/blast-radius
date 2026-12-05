import type { Advisory, BuildFinding, CiBuild, RepoFinding, ScopeReport } from "../../shared/contracts";
import type { Owners } from "../../agent/lib/owners";
import { assessBuilds } from "./ci";
import { findPackage, parsePackageLock } from "./lockfile";

export interface RepoFiles {
  repo: string;
  lockfile: string | null;
}

export function scan(advisory: Advisory, repos: RepoFiles[], builds: CiBuild[], owners: Owners, now = new Date()): ScopeReport {
  const usesPackage = new Set(repos.filter((r) => !r.lockfile || findPackage(parsePackageLock(r.lockfile, r.repo), advisory.package).length).map((r) => r.repo));
  const buildFindings = assessBuilds(builds.filter((b) => usesPackage.has(b.repo)), advisory);
  const findings: RepoFinding[] = repos.map(({ repo, lockfile }) => {
    const owner = owners.repos[repo]?.owner.name ?? "unknown";
    const fixStrategy = owners.repos[repo]?.fix ?? "pin";
    const repoBuilds = buildFindings.filter((b) => b.repo === repo);
    if (!lockfile) {
      return { repo, owner, affected: true, versions: ["unknown (no lockfile)"], direct: false, fixStrategy: "none", builds: repoBuilds, exposedSecrets: exposed(repoBuilds) };
    }
    const hits = findPackage(parsePackageLock(lockfile, repo), advisory.package).filter((o) => advisory.badVersions.includes(o.version));
    const affected = hits.length > 0;
    return {
      repo,
      owner,
      affected,
      versions: [...new Set(hits.map((h) => h.version))],
      direct: hits.some((h) => h.direct),
      fixStrategy: affected ? fixStrategy : "none",
      builds: repoBuilds,
      exposedSecrets: exposed(repoBuilds),
    };
  });
  const compromisedBuilds = buildFindings.filter((b) => b.verdict !== "clean");
  return {
    advisoryId: advisory.id,
    package: advisory.package,
    scannedAt: now.toISOString(),
    scannedRepos: repos.map((r) => r.repo),
    affectedRepos: findings.filter((f) => f.affected).map((f) => f.repo),
    compromisedBuilds,
    exposedSecrets: [...new Set(compromisedBuilds.flatMap((b) => b.secrets))],
    findings,
  };
}

function exposed(builds: BuildFinding[]) {
  return [...new Set(builds.filter((b) => b.verdict !== "clean").flatMap((b) => b.secrets))];
}

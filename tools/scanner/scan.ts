import type { Advisory, BuildFinding, CiBuild, RepoFinding, ScopeReport } from "../../shared/contracts";
import type { Owners } from "../../agent/lib/owners";
import { assessBuilds } from "./ci";
import { isBadVersion } from "./bad-version";
import { findPackage, parsePackageLock } from "./lockfile";

export interface RepoFiles {
  repo: string;
  lockfile: string | null;
}

/** Parses a lockfile; an unreadable one is reported, not allowed to crash the scan. */
function occurrences(lockfile: string, repo: string, pkg: string) {
  try {
    return findPackage(parsePackageLock(lockfile, repo), pkg);
  } catch {
    return undefined;
  }
}

export function scan(advisory: Advisory, repos: RepoFiles[], builds: CiBuild[], owners: Owners, now = new Date()): ScopeReport {
  const usesPackage = new Set(repos.filter((r) => !r.lockfile || occurrences(r.lockfile, r.repo, advisory.package)?.length !== 0).map((r) => r.repo));
  const buildFindings = assessBuilds(builds.filter((b) => usesPackage.has(b.repo)), advisory);
  const findings: RepoFinding[] = repos.map(({ repo, lockfile }) => {
    const owner = owners.repos[repo]?.owner.name ?? "unknown";
    const fixStrategy = owners.repos[repo]?.fix ?? "pin";
    const repoBuilds = buildFindings.filter((b) => b.repo === repo);
    if (!lockfile) {
      return { repo, owner, affected: true, versions: ["unknown (no lockfile)"], direct: false, fixStrategy: "none", builds: repoBuilds, exposedSecrets: exposed(repoBuilds) };
    }
    const found = occurrences(lockfile, repo, advisory.package);
    if (!found) {
      return { repo, owner, affected: true, versions: ["unknown (unreadable lockfile)"], direct: false, fixStrategy: "none", builds: repoBuilds, exposedSecrets: exposed(repoBuilds) };
    }
    const hits = found.filter((o) => isBadVersion(advisory, o.version));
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

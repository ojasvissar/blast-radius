import type { Advisory, BuildFinding, CiBuild } from "../../shared/contracts";
import { isBadVersion } from "./bad-version";

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Builds in the advisory window that installed a bad version. Missing logs and unreadable start times count as compromised. */
export function assessBuilds(builds: CiBuild[], advisory: Advisory): BuildFinding[] {
  const start = Date.parse(advisory.windowStart);
  const end = Date.parse(advisory.windowEnd);
  const pkg = escape(advisory.package);
  return builds
    .filter((b) => {
      const t = Date.parse(b.startedAt);
      return Number.isNaN(t) || (t >= start && t <= end);
    })
    .map((b) => {
      const base = { repo: b.repo, buildId: b.id, startedAt: b.startedAt, secrets: b.secrets };
      if (Number.isNaN(Date.parse(b.startedAt))) {
        return { ...base, verdict: "unverifiable" as const, reason: "start time unreadable; can't rule out the attack window" };
      }
      if (b.log == null || !b.log.trim()) {
        return { ...base, verdict: "unverifiable" as const, reason: "log missing or expired; treated as compromised" };
      }
      const logged = [...b.log.matchAll(new RegExp(`${pkg}(?:@|\\s+v?)(\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?)`, "g"))].map((m) => m[1]);
      const hits = [...new Set(logged.filter((v) => isBadVersion(advisory, v)))];
      if (hits.length) return { ...base, verdict: "ran_bad_version" as const, reason: `installed ${advisory.package}@${hits.join(", ")}` };
      if (!new RegExp(`${pkg}(?![\\w-])`).test(b.log)) {
        return { ...base, verdict: "unverifiable" as const, reason: `log never mentions ${advisory.package}; treated as compromised` };
      }
      return { ...base, verdict: "clean" as const, reason: "installed a safe version" };
    });
}

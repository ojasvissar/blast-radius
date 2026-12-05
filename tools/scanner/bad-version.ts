import type { Advisory } from "../../shared/contracts";
import { satisfiesRange } from "../watcher/semver";

/** True when the advisory covers this version: listed explicitly or inside one of its ranges (GitHub advisories). */
export function isBadVersion(advisory: Pick<Advisory, "badVersions" | "badRanges">, version: string): boolean {
  return advisory.badVersions.includes(version) || (advisory.badRanges ?? []).some((r) => satisfiesRange(version, r));
}

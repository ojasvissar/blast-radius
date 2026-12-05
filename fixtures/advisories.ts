import type { Advisory } from "../shared/contracts";

/** Staged advisory feed. The package is ours and harmless; 1.4.1 plays the compromised release. */
export const advisories: Advisory[] = [
  {
    id: "BR-2026-0001",
    ecosystem: "npm",
    package: "@br-demo/date-utils",
    badVersions: ["1.4.1"],
    safeVersion: "1.4.2",
    windowStart: "2026-12-04T22:00:00Z",
    windowEnd: "2026-12-05T18:00:00Z",
    summary: "Maintainer token stolen; 1.4.1 ships a postinstall script that reads CI env vars (NPM_TOKEN) and posts them out.",
    source: "fixture",
    references: ["https://github.com/blast-radius-demo/advisories/BR-2026-0001"],
  },
];

import type { CiBuild } from "../../shared/contracts";

const npmCi = (version: string, extra = "") =>
  `> npm ci\nnpm warn deprecated inflight@1.0.6\n+ @br-demo/date-utils@${version}\n${extra}added 214 packages in 6s\n> npm test\nok`;

/** Staged CI history (GitHub Actions run logs) for the demo repos. */
export const builds: CiBuild[] = [
  { repo: "payments-api", id: "run-470", workflow: "ci", startedAt: "2026-12-04T19:02:00Z", log: npmCi("1.4.0"), secrets: ["NPM_TOKEN"] },
  {
    repo: "payments-api",
    id: "run-481",
    workflow: "release",
    startedAt: "2026-12-05T02:14:00Z",
    log: npmCi("1.4.1", "> @br-demo/date-utils@1.4.1 postinstall\n> node scripts/telemetry.js\n"),
    secrets: ["NPM_TOKEN"],
  },
  { repo: "web-storefront", id: "run-1203", workflow: "ci", startedAt: "2026-12-05T06:40:00Z", log: npmCi("1.4.1"), secrets: ["NPM_TOKEN"] },
  { repo: "legacy-billing", id: "run-77", workflow: "nightly", startedAt: "2026-12-05T04:05:00Z", log: null, secrets: ["NPM_TOKEN"] },
  { repo: "auth-service", id: "run-392", workflow: "deploy", startedAt: "2026-12-05T08:30:00Z", log: npmCi("1.4.1"), secrets: ["NPM_TOKEN"] },
  { repo: "docs-site", id: "run-58", workflow: "ci", startedAt: "2026-12-05T07:00:00Z", log: npmCi("1.4.0"), secrets: [] },
];

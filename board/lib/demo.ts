import { incidentSchema } from "./incident";

// Staged snapshot aligned to fixtures/ (PR #1) and demo/ (PR #3).
// Deliberately no invented PR/session links, real contacts or credentials.
export const demoIncident = incidentSchema.parse({
  id: "BR-001",
  title: "Supply-chain incident",
  status: "mitigating",
  startedAt: "2026-12-05T11:31:00Z",
  updatedAt: "2026-12-05T11:34:00Z",
  package: {
    name: "@br-demo/date-utils",
    compromisedVersion: "1.4.1",
    safeVersion: "1.4.2",
  },
  attackWindow: { start: "2026-12-05T09:00:00Z", end: "2026-12-05T11:00:00Z" },
  repos: [
    {
      name: "payments-api",
      owner: "Avery Chen",
      version: "1.4.1",
      exposure: "affected",
      ci: "compromised",
      compromisedBuilds: 1,
      fix: "awaiting_approval",
      detail:
        "Pin to 1.4.2 prepared. Waiting for the repo owner's approval by text.",
    },
    {
      name: "invoice-worker",
      owner: "Riley Shah",
      version: "1.4.1",
      exposure: "affected",
      ci: "compromised",
      compromisedBuilds: 1,
      fix: "in_progress",
      detail:
        "Hard fix: update formatDateRange to the new options-object API. Assigned to Devin.",
    },
    {
      name: "legacy-billing",
      owner: "Jordan Rivera",
      version: "1.4.1",
      exposure: "affected",
      ci: "unverifiable",
      compromisedBuilds: 0,
      fix: "skipped",
      detail:
        "Skipped by the incident lead: repo is frozen. CI logs are missing; treat the build as compromised.",
    },
    {
      name: "customer-portal",
      owner: "Sam Taylor",
      version: "1.4.0",
      exposure: "clear",
      ci: "clear",
      compromisedBuilds: 0,
      fix: "not_started",
      detail: "Lockfile resolves the clean version. No fix required.",
    },
    {
      name: "reporting-api",
      owner: "Morgan Park",
      version: "1.4.2",
      exposure: "clear",
      ci: "clear",
      compromisedBuilds: 0,
      fix: "not_started",
      detail: "Already on the safe version. No fix required.",
    },
  ],
  secrets: [
    {
      name: "NPM_TOKEN",
      owner: "Casey Brooks",
      status: "escalated",
      detail:
        "Exposed in affected CI builds. Owner silent; backup Jamie Brooks notified. Not rotated without approval.",
    },
  ],
  activity: [
    {
      id: "a1",
      at: "2026-12-05T11:34:00Z",
      kind: "escalation",
      text: "Rotation approval escalated to Jamie Brooks. NPM_TOKEN remains exposed.",
    },
    {
      id: "a2",
      at: "2026-12-05T11:33:48Z",
      kind: "refusal",
      text: "Rotation reply refused: sender is not the named secret owner. No action taken.",
    },
    {
      id: "a3",
      at: "2026-12-05T11:32:32Z",
      kind: "approval",
      text: "Avery Chen notified. Waiting for approval to merge the payments-api fix.",
    },
    {
      id: "a4",
      at: "2026-12-05T11:32:10Z",
      kind: "steering",
      text: "Lead requested: skip legacy-billing, it's frozen. Running plan updated.",
    },
    {
      id: "a5",
      at: "2026-12-05T11:31:42Z",
      kind: "scan",
      text: "5 repos scanned. 3 affected, 2 confirmed bad CI installs, 1 unverifiable build.",
    },
    {
      id: "a6",
      at: "2026-12-05T11:31:00Z",
      kind: "fix",
      text: "Incident opened. Hard fix for invoice-worker assigned to Devin.",
    },
  ],
});

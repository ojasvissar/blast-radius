import { z } from "zod";

// A board-owned read model, not the shared agent contract. Unknown fields are
// stripped so phone numbers, tokens and other producer data never reach the UI.
const text = z.string().min(1).max(2000);
const timestamp = z.iso.datetime({ offset: true });
const githubPr = z
  .url()
  .refine(
    (value) => /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(value),
    "Expected a GitHub PR URL",
  );
const devinSession = z
  .url()
  .refine(
    (value) =>
      /^https:\/\/app\.devin\.ai\/sessions\/[a-zA-Z0-9-]+$/.test(value),
    "Expected a Devin session URL",
  );

export const incidentSchema = z.object({
  id: text,
  title: text,
  status: z.enum(["investigating", "mitigating", "monitoring", "closed"]),
  startedAt: timestamp,
  updatedAt: timestamp,
  package: z.object({
    name: text,
    compromisedVersion: text,
    safeVersion: text,
  }),
  attackWindow: z.object({ start: timestamp, end: timestamp }),
  repos: z
    .array(
      z.object({
        name: text,
        owner: text,
        version: text,
        exposure: z.enum(["affected", "clear", "unknown"]),
        ci: z.enum(["compromised", "unverifiable", "clear", "pending"]),
        compromisedBuilds: z.number().int().nonnegative(),
        fix: z.enum([
          "not_started",
          "in_progress",
          "awaiting_approval",
          "merged",
          "failed",
          "needs_human",
          "skipped",
        ]),
        detail: text,
        pr: z
          .object({
            url: githubPr,
            number: z.number().int().positive(),
            ci: z.enum(["pending", "passed", "failed"]),
          })
          .optional(),
        devinUrl: devinSession.optional(),
      }),
    )
    .max(100),
  secrets: z
    .array(
      z.object({
        name: text,
        owner: text,
        status: z.enum([
          "exposed",
          "awaiting_approval",
          "escalated",
          "rotated",
        ]),
        detail: text,
      }),
    )
    .max(100),
  activity: z
    .array(
      z.object({
        id: text,
        at: timestamp,
        kind: z.enum([
          "scan",
          "fix",
          "approval",
          "escalation",
          "refusal",
          "steering",
          "close",
        ]),
        text,
      }),
    )
    .max(500),
});

export type Incident = z.infer<typeof incidentSchema>;
export type Snapshot = { mode: "demo" | "live"; incident: Incident };

export function summarize(incident: Incident) {
  return {
    scanned: incident.repos.length,
    affected: incident.repos.filter((repo) => repo.exposure === "affected")
      .length,
    compromisedBuilds: incident.repos.reduce(
      (total, repo) => total + repo.compromisedBuilds,
      0,
    ),
    unverifiableBuilds: incident.repos.filter(
      (repo) => repo.ci === "unverifiable",
    ).length,
    exposedSecrets: incident.secrets.filter(
      (secret) => secret.status !== "rotated",
    ).length,
    merged: incident.repos.filter((repo) => repo.fix === "merged").length,
  };
}

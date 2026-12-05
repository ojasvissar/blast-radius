import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import type { Person } from "../../shared/contracts";

const person = z.object({ name: z.string(), phone: z.string() });
const schema = z.object({
  lead: person,
  backup: person.optional(),
  repos: z.record(
    z.string(),
    z.object({ owner: person, backup: person.optional(), fix: z.enum(["pin", "devin"]).default("pin"), frozen: z.boolean().optional() }),
  ),
  secrets: z.record(z.string(), z.object({ owner: person, backup: person.optional(), repos: z.array(z.string()).default([]) })),
});
export type Owners = z.infer<typeof schema>;

export function normalizePhone(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes("@")) return trimmed.toLowerCase();
  const digits = trimmed.replace(/[^\d]/g, "");
  if (!digits) return trimmed;
  if (trimmed.startsWith("+")) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  return `+${digits}`;
}

function normalize(owners: Owners): Owners {
  const fix = (p: Person) => ({ ...p, phone: normalizePhone(p.phone) });
  return {
    lead: fix(owners.lead),
    backup: owners.backup && fix(owners.backup),
    repos: Object.fromEntries(
      Object.entries(owners.repos).map(([k, v]) => [k, { ...v, owner: fix(v.owner), backup: v.backup && fix(v.backup) }]),
    ),
    secrets: Object.fromEntries(
      Object.entries(owners.secrets).map(([k, v]) => [k, { ...v, owner: fix(v.owner), backup: v.backup && fix(v.backup) }]),
    ),
  };
}

export function parseOwners(text: string): Owners {
  return normalize(schema.parse(parse(text)));
}

let cached: Owners | undefined;
export function loadOwners(env: NodeJS.ProcessEnv = process.env): Owners {
  if (cached) return cached;
  if (env.OWNERS_YAML) return (cached = parseOwners(env.OWNERS_YAML));
  const candidates = [env.OWNERS_FILE, "owners.local.yaml", "owners.yaml"].filter(Boolean) as string[];
  for (const file of candidates) {
    const path = resolve(file);
    if (existsSync(path)) return (cached = parseOwners(readFileSync(path, "utf8")));
  }
  throw new Error("No owners config: set OWNERS_YAML or add owners.yaml");
}

export function setOwners(owners: Owners | undefined) {
  cached = owners && normalize(owners);
}

export function backupFor(owners: Owners, explicit?: Person): Person | undefined {
  return explicit ?? owners.backup;
}

export function personByPhone(owners: Owners, phone: string): Person | undefined {
  const all = [owners.lead, owners.backup, ...Object.values(owners.repos).flatMap((r) => [r.owner, r.backup]), ...Object.values(owners.secrets).flatMap((s) => [s.owner, s.backup])];
  return all.find((p) => p && p.phone === normalizePhone(phone));
}

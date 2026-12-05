import { config } from "../../shared/config";
import type { Delivery } from "../../shared/notify";
import { sendAll } from "../../shared/notify";
import { readIncident, store } from "../../shared/state";
import { findPackage, parsePackageLock } from "../../tools/scanner/lockfile";
import { affects, FEEDS, type Feed, type FeedAdvisory } from "../../tools/watcher/feeds";
import { loadRepos } from "./incident";
import { loadOwners } from "./owners";

const KEY = "blast-radius:watch";
const OVERLAP_MS = 60 * 60_000;
const MAX_ALERTED = 500;

export interface WatchState {
  /** Per feed: read from this time (minus an overlap for publishing lag). Only advances when the feed was read. */
  cursors: Record<string, string>;
  /** Advisory ids (and aliases) already texted to the lead. */
  alerted: string[];
  /** Matching advisories whose text failed; retried next pass. */
  retry: FeedAdvisory[];
  /** Where a feed that has never been read successfully starts. */
  since?: string;
}

export interface WatchHit {
  advisory: FeedAdvisory;
  uses: Array<{ repo: string; name: string; version: string; direct: boolean }>;
}

export interface WatchResult {
  checked: number;
  hits: WatchHit[];
  sent: Delivery[];
  errors: string[];
}

/** Feeds from WATCH_FEEDS ("osv,github", "fixture"); dry run defaults to the staged fixture so demos stay offline. */
export function feedsFromEnv(env: NodeJS.ProcessEnv = process.env): Record<string, Feed> {
  const names = (env.WATCH_FEEDS || (config(env).dryRun ? "fixture" : "osv,github")).split(",").map((s) => s.trim()).filter(Boolean);
  return Object.fromEntries(names.filter((n) => FEEDS[n]).map((n) => [n, FEEDS[n]]));
}

const lookbackMs = () => {
  const n = Number(process.env.WATCH_LOOKBACK_MS);
  return Number.isFinite(n) && n > 0 ? n : 24 * 60 * 60_000;
};

export function resetWatch() {
  return store().setJson(KEY, null);
}

/**
 * Reads new npm malware advisories, matches them against every repo's lockfile and texts the lead
 * about each match once. It only warns: opening an incident is still the lead's call.
 */
export async function watchOnce(now = new Date(), feeds: Record<string, Feed> = feedsFromEnv()): Promise<WatchResult> {
  const s = store();
  const saved = await s.getJson<WatchState>(KEY);
  const start = saved?.since ?? new Date(now.getTime() - lookbackMs()).toISOString();
  const cursors = { ...(saved?.cursors ?? {}) };
  const alerted = new Set(saved?.alerted ?? []);
  const errors: string[] = [];

  const batch: FeedAdvisory[] = [...(saved?.retry ?? [])];
  for (const [name, feed] of Object.entries(feeds)) {
    try {
      for (const a of await feed(new Date(Date.parse(cursors[name] ?? start) - OVERLAP_MS))) batch.push(a);
      cursors[name] = now.toISOString();
    } catch (error) {
      errors.push(`${name}: ${String(error instanceof Error ? error.message : error).slice(0, 160)}`);
    }
  }
  const fresh: FeedAdvisory[] = [];
  const inBatch = new Set<string>();
  for (const a of batch) {
    const ids = [a.id, ...a.aliases];
    if (ids.some((id) => alerted.has(id) || inBatch.has(id))) continue;
    ids.forEach((id) => inBatch.add(id));
    fresh.push(a);
  }

  const owners = loadOwners();
  const graphs = (await loadRepos()).flatMap((r) => {
    if (!r.lockfile) return [];
    try {
      return [{ repo: r.repo, graph: parsePackageLock(r.lockfile, r.repo) }];
    } catch {
      errors.push(`${r.repo}: lockfile unreadable`);
      return [];
    }
  });

  const incident = await readIncident();
  const handled = incident?.status === "open" ? incident.advisory.package : undefined;
  const hits: WatchHit[] = [];
  for (const advisory of fresh) {
    const uses = graphs.flatMap(({ repo, graph }) =>
      advisory.packages.flatMap((p) => findPackage(graph, p.name).filter((o) => affects(p, o.version)).map((o) => ({ repo, name: o.name, version: o.version, direct: o.direct }))),
    );
    if (uses.length) hits.push({ advisory, uses });
  }

  const markAlerted = (h: WatchHit) => [h.advisory.id, ...h.advisory.aliases].forEach((id) => alerted.add(id));
  const toSend = hits.filter((h) => {
    if (!h.uses.some((u) => u.name === handled)) return true;
    markAlerted(h); // already being handled in the open incident
    return false;
  });
  const sent = toSend.length ? await sendAll(toSend.map((h) => ({ to: owners.lead, text: alertText(h) })), owners.lead) : [];
  const retry: FeedAdvisory[] = [];
  toSend.forEach((h, i) => (sent[i]?.ok ? markAlerted(h) : retry.push(h.advisory)));

  await s.setJson(KEY, { since: start, cursors, alerted: [...alerted].slice(-MAX_ALERTED), retry: retry.slice(0, 50) } satisfies WatchState);
  return { checked: fresh.length, hits, sent, errors };
}

export function alertText({ advisory, uses }: WatchHit): string {
  const first = uses[0];
  const repos = [...new Set(uses.map((u) => `${u.repo} (${u.name}@${u.version}${u.direct ? ", direct" : ""})`))].join(", ");
  const source = { osv: "OSV", github: "GitHub Advisory Database", fixture: "staged feed" }[advisory.source];
  return [
    `Blast Radius watch: ${advisory.id} (${source}) reports ${first.name} as malicious: ${advisory.summary}`,
    `Used in: ${repos}.`,
    `Reply "${first.name} ${first.version} is compromised" to open an incident.${advisory.url ? ` ${advisory.url}` : ""}`,
  ].join("\n");
}

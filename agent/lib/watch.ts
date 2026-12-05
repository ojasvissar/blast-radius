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
  /** Feeds are read from this time (minus an overlap for publishing lag). */
  since: string;
  /** Advisory ids (and aliases) already texted to the lead. */
  alerted: string[];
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
  const state = (await s.getJson<WatchState>(KEY)) ?? { since: new Date(now.getTime() - lookbackMs()).toISOString(), alerted: [] };
  const since = new Date(Date.parse(state.since) - OVERLAP_MS);
  const alerted = new Set(state.alerted);
  const errors: string[] = [];

  const batch: FeedAdvisory[] = [];
  for (const [name, feed] of Object.entries(feeds)) {
    try {
      batch.push(...(await feed(since)));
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
    if (!uses.length) continue;
    hits.push({ advisory, uses });
    [advisory.id, ...advisory.aliases].forEach((id) => alerted.add(id));
  }

  const texts = hits
    .filter((h) => !h.uses.some((u) => u.name === handled))
    .map((h) => ({ to: owners.lead, text: alertText(h) }));
  const sent = texts.length ? await sendAll(texts, owners.lead) : [];

  await s.setJson(KEY, { since: now.toISOString(), alerted: [...alerted].slice(-MAX_ALERTED) } satisfies WatchState);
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

import { advisories } from "../../fixtures/advisories";
import { inOsvAffected, satisfiesRange, type OsvRange } from "./semver";

export interface FeedPackage {
  name: string;
  /** Human-readable range, e.g. ">= 0" or "1.4.1". */
  range: string;
  versions?: string[];
  osvRanges?: OsvRange[];
}

export interface FeedAdvisory {
  id: string;
  aliases: string[];
  source: "osv" | "github" | "fixture";
  published: string;
  summary: string;
  url: string;
  packages: FeedPackage[];
}

export type Feed = (since: Date) => Promise<FeedAdvisory[]>;

export function affects(p: FeedPackage, version: string): boolean {
  if (p.versions || p.osvRanges) return inOsvAffected(version, p.versions, p.osvRanges);
  return satisfiesRange(version, p.range);
}

const OSV_INDEX = "https://osv-vulnerabilities.storage.googleapis.com/npm/modified_id.csv";

interface OsvRecord {
  id: string;
  aliases?: string[];
  summary?: string;
  details?: string;
  published?: string;
  modified?: string;
  affected?: Array<{ package?: { ecosystem?: string; name?: string }; versions?: string[]; ranges?: OsvRange[] }>;
}

/** New npm malware (MAL-*) in OSV since `since`. The index is sorted newest first. */
export async function osvMalware(since: Date, fetchImpl: typeof fetch = fetch): Promise<FeedAdvisory[]> {
  const res = await fetchImpl(OSV_INDEX, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`OSV index ${res.status}`);
  const ids: string[] = [];
  for (const line of (await res.text()).split("\n")) {
    const [modified, id] = line.trim().split(",");
    if (!id) continue;
    if (Date.parse(modified) < since.getTime()) break;
    if (id.startsWith("MAL-")) ids.push(id);
  }
  const out: FeedAdvisory[] = [];
  for (let i = 0; i < ids.length; i += 10) {
    const batch = await Promise.all(
      ids.slice(i, i + 10).map(async (id) => {
        const r = await fetchImpl(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(15_000) });
        return r.ok ? ((await r.json()) as OsvRecord) : undefined;
      }),
    );
    for (const v of batch) {
      if (!v) continue;
      // Filtered by the index's modified time, not `published`: OSV often imports a report days after it was published.
      const published = v.published ?? v.modified ?? "";
      const packages = (v.affected ?? [])
        .filter((a) => a.package?.ecosystem === "npm" && a.package.name)
        .map((a) => ({ name: a.package!.name!, range: a.versions?.length ? a.versions.join(", ") : "all versions", versions: a.versions ?? [], osvRanges: a.ranges ?? [] }));
      if (packages.length) out.push({ id: v.id, aliases: v.aliases ?? [], source: "osv", published, summary: v.summary ?? v.details?.slice(0, 160) ?? "Malicious package", url: `https://osv.dev/vulnerability/${v.id}`, packages });
    }
  }
  return out;
}

interface GithubAdvisory {
  ghsa_id: string;
  cve_id?: string | null;
  html_url: string;
  summary: string;
  published_at: string;
  identifiers?: Array<{ value: string }>;
  vulnerabilities?: Array<{ package?: { ecosystem?: string; name?: string }; vulnerable_version_range?: string | null }>;
}

function nextPageUrl(link: string | null): string | undefined {
  return link?.match(/<([^>]+)>\s*;\s*rel="next"/i)?.[1];
}

/** New npm malware advisories in the GitHub Advisory Database. A token is optional (raises the rate limit). */
export async function githubMalware(since: Date, fetchImpl: typeof fetch = fetch, token = process.env.GITHUB_TOKEN): Promise<FeedAdvisory[]> {
  let url: string | undefined = `https://api.github.com/advisories?ecosystem=npm&type=malware&sort=published&direction=desc&per_page=100&published=${encodeURIComponent(`>=${since.toISOString().slice(0, 10)}`)}`;
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "blast-radius-watch", "x-github-api-version": "2022-11-28" };
  if (token) headers.authorization = `Bearer ${token}`;
  const items: GithubAdvisory[] = [];
  for (let pages = 0; url && pages < 20; pages++) {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`GitHub advisories ${res.status}`);
    const page = (await res.json()) as GithubAdvisory[];
    items.push(...page);
    const last = page.at(-1);
    const nextUrl = nextPageUrl(res.headers.get("link"));
    url = nextUrl && last && Date.parse(last.published_at) >= since.getTime()
      ? nextUrl
      : undefined;
  }
  return items
    .filter((a) => Date.parse(a.published_at) >= since.getTime())
    .map((a) => ({
      id: a.ghsa_id,
      aliases: [a.cve_id, ...(a.identifiers ?? []).map((i) => i.value)].filter((x): x is string => !!x && x !== a.ghsa_id),
      source: "github" as const,
      published: a.published_at,
      summary: a.summary,
      url: a.html_url,
      packages: (a.vulnerabilities ?? [])
        .filter((v) => v.package?.ecosystem === "npm" && v.package.name)
        .map((v) => ({ name: v.package!.name!, range: v.vulnerable_version_range || ">= 0" })),
    }))
    .filter((a) => a.packages.length);
}

/** GitHub malware advisories that cover pkg@version (used when the lead opens an incident from a GitHub alert). */
export async function githubMalwareFor(pkg: string, version: string, fetchImpl: typeof fetch = fetch, token = process.env.GITHUB_TOKEN): Promise<FeedAdvisory[]> {
  const url = `https://api.github.com/advisories?ecosystem=npm&type=malware&per_page=20&affects=${encodeURIComponent(`${pkg}@${version}`)}`;
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "blast-radius-watch", "x-github-api-version": "2022-11-28" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`GitHub advisories ${res.status}`);
  return ((await res.json()) as GithubAdvisory[]).map((a) => ({
    id: a.ghsa_id,
    aliases: [],
    source: "github" as const,
    published: a.published_at,
    summary: a.summary,
    url: a.html_url,
    packages: (a.vulnerabilities ?? []).filter((v) => v.package?.name === pkg).map((v) => ({ name: pkg, range: v.vulnerable_version_range || ">= 0" })),
  })).filter((a) => a.packages.some((p) => affects(p, version)));
}

/** The staged demo advisory, served as if a feed had just published it. */
export async function fixtureMalware(): Promise<FeedAdvisory[]> {
  return advisories.map((a) => ({
    id: a.id,
    aliases: [],
    source: "fixture" as const,
    published: a.windowEnd,
    summary: a.summary,
    url: a.references?.[0] ?? "",
    packages: [{ name: a.package, range: a.badVersions.join(", "), versions: a.badVersions }],
  }));
}

export const FEEDS: Record<string, Feed> = { osv: (s) => osvMalware(s), github: (s) => githubMalware(s), fixture: () => fixtureMalware() };

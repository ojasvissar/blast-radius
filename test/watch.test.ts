import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findAdvisory, openIncident } from "../agent/lib/incident";
import { parseOwners, setOwners } from "../agent/lib/owners";
import { watchOnce } from "../agent/lib/watch";
import { MemoryStore, setStore } from "../shared/state";
import { DryRunGitHub, setGitHub } from "../tools/fixers/github";
import { assessBuilds } from "../tools/scanner/ci";
import { scan } from "../tools/scanner/scan";
import { affects, fixtureMalware, githubMalware, osvMalware, type FeedAdvisory } from "../tools/watcher/feeds";
import { compare, inOsvAffected, satisfiesRange } from "../tools/watcher/semver";

const LEAD = "+15550000001";
const now = new Date("2026-12-05T19:00:00Z");
const read = (repo: string, path: string) => {
  try {
    return readFileSync(`demo/repos/${repo}/${path}`, "utf8");
  } catch {
    return null;
  }
};

beforeEach(() => {
  process.env.BLAST_DRY_RUN = "1";
  process.env.BLAST_OUTBOX_FILE = ".data/test-outbox.jsonl";
  delete process.env.KEIKI_API_KEY;
  setOwners(parseOwners(readFileSync("owners.yaml", "utf8")));
  setStore(new MemoryStore());
  setGitHub(new DryRunGitHub("blast-radius-demo", read));
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.KEIKI_API_KEY;
  delete process.env.KEIKI_AGENT_ID;
});

const adv = (id: string, name: string, range: string, extra: Partial<FeedAdvisory> = {}): FeedAdvisory => ({
  id, aliases: [], source: "github", published: now.toISOString(), summary: "Malware", url: `https://example.test/${id}`, packages: [{ name, range }], ...extra,
});
const feed = (...list: FeedAdvisory[]) => ({ test: async () => list });

describe("semver ranges", () => {
  it("compares versions and prereleases", () => {
    expect(compare("1.4.1", "1.4.10")).toBe(-1);
    expect(compare("1.4.1-beta.2", "1.4.1")).toBe(-1);
    expect(compare("v2.0.0", "2.0")).toBe(0);
  });
  it("evaluates GitHub ranges", () => {
    expect(satisfiesRange("1.4.1", ">= 0")).toBe(true);
    expect(satisfiesRange("1.4.1", "= 1.4.1")).toBe(true);
    expect(satisfiesRange("1.4.2", "= 1.4.1")).toBe(false);
    expect(satisfiesRange("1.2.3", ">= 1.0.0, < 1.2.3")).toBe(false);
    expect(satisfiesRange("1.2.2", ">= 1.0.0, < 1.2.3")).toBe(true);
  });
  it("evaluates OSV events", () => {
    const ranges = [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "1.4.2" }] }];
    expect(inOsvAffected("1.4.1", [], ranges)).toBe(true);
    expect(inOsvAffected("1.4.2", [], ranges)).toBe(false);
    expect(inOsvAffected("3.0.0", [], [{ type: "SEMVER", events: [{ introduced: "2.0.0" }, { last_affected: "3.0.0" }] }])).toBe(true);
    expect(inOsvAffected("9.9.9", [], [{ type: "ECOSYSTEM", events: [{ introduced: "0" }] }])).toBe(true);
    expect(inOsvAffected("1.0.0", ["2.0.0"], [])).toBe(false);
  });
});

describe("feeds", () => {
  it("reads new MAL entries from the OSV index", async () => {
    const fetch = (async (url: string) => {
      if (url.endsWith("modified_id.csv")) return new Response("2026-12-05T18:00:00Z,MAL-2026-2\n2026-12-05T17:00:00Z,GHSA-xxxx\n2026-12-01T00:00:00Z,MAL-2026-1\n");
      return Response.json({ id: "MAL-2026-2", aliases: ["GHSA-abcd"], summary: "Malicious code in evil-pkg", published: "2026-12-05T17:59:00Z", affected: [{ package: { ecosystem: "npm", name: "evil-pkg" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }] }] }] });
    }) as typeof globalThis.fetch;
    const list = await osvMalware(new Date("2026-12-05T00:00:00Z"), fetch);
    expect(list.map((a) => a.id)).toEqual(["MAL-2026-2"]);
    expect(affects(list[0].packages[0], "1.0.0")).toBe(true);
  });
  it("reads every new MAL entry from the OSV index", async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `MAL-2026-${i + 1}`);
    const index = ids.map((id) => `2026-12-05T18:00:00Z,${id}`).join("\n");
    const fetch = (async (url: string) => {
      if (url.endsWith("modified_id.csv")) return new Response(index);
      const id = decodeURIComponent(url.split("/").at(-1)!);
      return Response.json({ id, affected: [{ package: { ecosystem: "npm", name: "evil-pkg" } }] });
    }) as typeof globalThis.fetch;
    const list = await osvMalware(new Date("2026-12-05T00:00:00Z"), fetch);
    expect(list.map((a) => a.id)).toEqual(ids);
  });
  it("reads GitHub malware advisories", async () => {
    const fetch = (async () =>
      Response.json([{ ghsa_id: "GHSA-1", cve_id: null, html_url: "https://github.com/advisories/GHSA-1", summary: "Malware in evil-pkg", published_at: "2026-12-05T10:00:00Z", vulnerabilities: [{ package: { ecosystem: "npm", name: "evil-pkg" }, vulnerable_version_range: ">= 0" }] }])) as unknown as typeof globalThis.fetch;
    const list = await githubMalware(new Date("2026-12-05T00:00:00Z"), fetch, undefined);
    expect(list[0]).toMatchObject({ id: "GHSA-1", packages: [{ name: "evil-pkg", range: ">= 0" }] });
  });
  it("follows GitHub advisory pagination while the page is within the date range", async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ghsa_id: `GHSA-${i + 1}`,
      html_url: `https://github.com/advisories/GHSA-${i + 1}`,
      summary: "Malware in evil-pkg",
      published_at: "2026-12-05T10:00:00Z",
      vulnerabilities: [{ package: { ecosystem: "npm", name: "evil-pkg" }, vulnerable_version_range: ">= 0" }],
    }));
    const secondPage = [{
      ghsa_id: "GHSA-101",
      html_url: "https://github.com/advisories/GHSA-101",
      summary: "Malware in evil-pkg",
      published_at: "2026-12-05T10:00:00Z",
      vulnerabilities: [{ package: { ecosystem: "npm", name: "evil-pkg" }, vulnerable_version_range: ">= 0" }],
    }];
    const fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("page=2")) return Response.json(secondPage);
      return Response.json(firstPage, { headers: { link: '<https://api.github.com/advisories?page=2>; rel="next"' } });
    }) as unknown as typeof globalThis.fetch;
    const list = await githubMalware(new Date("2026-12-05T00:00:00Z"), fetch, undefined);
    expect(list).toHaveLength(101);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("follows all GitHub advisory pages in a large backfill", async () => {
    const fetch = vi.fn(async (url: string | URL | Request) => {
      const page = Number(new URL(String(url)).searchParams.get("page") ?? "1");
      const advisories = Array.from({ length: 100 }, (_, i) => ({
        ghsa_id: `GHSA-${page}-${i + 1}`,
        html_url: `https://github.com/advisories/GHSA-${page}-${i + 1}`,
        summary: "Malware in evil-pkg",
        published_at: "2026-12-05T10:00:00Z",
        vulnerabilities: [{ package: { ecosystem: "npm", name: "evil-pkg" }, vulnerable_version_range: ">= 0" }],
      }));
      const init = page < 25
        ? { headers: { link: `<https://api.github.com/advisories?page=${page + 1}>; rel="next"` } }
        : undefined;
      return Response.json(advisories, init);
    }) as unknown as typeof globalThis.fetch;
    const list = await githubMalware(new Date("2026-12-05T00:00:00Z"), fetch, undefined);
    expect(list).toHaveLength(2500);
    expect(fetch).toHaveBeenCalledTimes(25);
  });
  it("stops GitHub advisory pagination when the last item is older than since", async () => {
    const fetch = vi.fn(async () => Response.json([
      {
        ghsa_id: "GHSA-new",
        html_url: "https://github.com/advisories/GHSA-new",
        summary: "Malware in evil-pkg",
        published_at: "2026-12-05T10:00:00Z",
        vulnerabilities: [{ package: { ecosystem: "npm", name: "evil-pkg" }, vulnerable_version_range: ">= 0" }],
      },
      {
        ghsa_id: "GHSA-old",
        html_url: "https://github.com/advisories/GHSA-old",
        summary: "Older malware in evil-pkg",
        published_at: "2026-12-04T10:00:00Z",
        vulnerabilities: [{ package: { ecosystem: "npm", name: "evil-pkg" }, vulnerable_version_range: ">= 0" }],
      },
    ], { headers: { link: '<https://api.github.com/advisories?page=2>; rel="next"' } })) as unknown as typeof globalThis.fetch;
    const list = await githubMalware(new Date("2026-12-05T00:00:00Z"), fetch, undefined);
    expect(list.map((a) => a.id)).toEqual(["GHSA-new"]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("watchOnce", () => {
  it("texts the lead once about the staged advisory, naming the repos that use it", async () => {
    const r = await watchOnce(now, { fixture: fixtureMalware });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0].to.phone).toBe(LEAD);
    expect(r.sent[0].text).toMatch(/BR-2026-0001/);
    expect(r.sent[0].text).toMatch(/payments-api \(@br-demo\/date-utils@1\.4\.1, direct\)/);
    expect(r.sent[0].text).not.toMatch(/docs-site/);
    expect(r.sent[0].text).toMatch(/Reply "@br-demo\/date-utils 1\.4\.1 is compromised"/);
    const again = await watchOnce(new Date(now.getTime() + 300_000), { fixture: fixtureMalware });
    expect(again.sent).toHaveLength(0);
  });
  it("stays quiet when no repo uses the package or the version is safe", async () => {
    const r = await watchOnce(now, feed(adv("GHSA-a", "left-pad-evil", ">= 0"), adv("GHSA-b", "@br-demo/date-utils", "= 9.9.9")));
    expect(r.checked).toBe(2);
    expect(r.sent).toHaveLength(0);
  });
  it("dedupes the same malware reported by OSV and GitHub", async () => {
    const r = await watchOnce(now, feed(adv("MAL-1", "@br-demo/date-utils", ">= 0", { aliases: ["GHSA-z"], source: "osv" }), adv("GHSA-z", "@br-demo/date-utils", ">= 0")));
    expect(r.sent).toHaveLength(1);
  });
  it("doesn't re-alert the lead about the package of the open incident", async () => {
    await openIncident(LEAD, "@br-demo/date-utils", "1.4.1", now);
    const r = await watchOnce(now, { fixture: fixtureMalware });
    expect(r.hits).toHaveLength(1);
    expect(r.sent.filter((s) => /Blast Radius watch/.test(s.text))).toHaveLength(0);
  });
  it("keeps going when a feed is down", async () => {
    const r = await watchOnce(now, { down: async () => { throw new Error("503"); }, fixture: fixtureMalware });
    expect(r.errors[0]).toMatch(/down: 503/);
    expect(r.sent).toHaveLength(1);
  });
  it("retries an alert whose text failed", async () => {
    process.env.KEIKI_API_KEY = "k";
    process.env.KEIKI_AGENT_ID = "a";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    const first = await watchOnce(now, { fixture: async () => [] , staged: fixtureMalware });
    expect(first.sent[0]).toMatchObject({ ok: false });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 201 })));
    const second = await watchOnce(new Date(now.getTime() + 300_000), { staged: async () => [] });
    expect(second.sent.filter((d) => d.ok && /Blast Radius watch/.test(d.text))).toHaveLength(1);
  });
  it("re-reads a feed from where it last succeeded", async () => {
    const seen: Date[] = [];
    let fail = true;
    const flaky = async (since: Date) => {
      seen.push(since);
      if (fail) throw new Error("503");
      return [];
    };
    await watchOnce(now, { flaky });
    await watchOnce(new Date(now.getTime() + 86_400_000), { flaky });
    fail = false;
    await watchOnce(new Date(now.getTime() + 2 * 86_400_000), { flaky });
    expect(seen[2].getTime()).toBe(seen[0].getTime());
  });
});

describe("findAdvisory", () => {
  it("opens from a GitHub-only malware advisory", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      String(url).includes("api.osv.dev")
        ? Response.json({})
        : Response.json([{ ghsa_id: "GHSA-9", html_url: "https://github.com/advisories/GHSA-9", summary: "Malware in evil-pkg", published_at: "2026-12-05T10:00:00Z", vulnerabilities: [{ package: { ecosystem: "npm", name: "evil-pkg" }, vulnerable_version_range: ">= 0" }] }]),
    ));
    const { advisory } = await findAdvisory("evil-pkg", "2.0.0");
    expect(advisory).toMatchObject({ id: "GHSA-9", source: "github", badVersions: ["2.0.0"] });
  });
  it("treats every version in a GitHub range as bad in lockfiles and CI logs", async () => {
    const advisory = { id: "GHSA-8", ecosystem: "npm" as const, package: "@br-demo/date-utils", badVersions: ["1.4.0"], badRanges: [">= 1.4.0, < 1.4.2"], safeVersion: "", windowStart: "2026-12-01T00:00:00Z", windowEnd: "2026-12-06T00:00:00Z", summary: "", source: "github" as const };
    const report = scan(advisory, ["payments-api", "docs-site"].map((repo) => ({ repo, lockfile: read(repo, "package-lock.json") })), [], parseOwners(readFileSync("owners.yaml", "utf8")));
    expect(report.findings.find((f) => f.repo === "payments-api")?.versions).toEqual(["1.4.1"]);
    const [build] = assessBuilds([{ id: "1", repo: "payments-api", startedAt: "2026-12-02T00:00:00Z", secrets: [], log: "added @br-demo/date-utils@1.4.1" }], advisory);
    expect(build.verdict).toBe("ran_bad_version");
  });
  it("keeps the GitHub range on the incident advisory", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      String(url).includes("api.osv.dev")
        ? Response.json({})
        : Response.json([{ ghsa_id: "GHSA-8", html_url: "https://github.com/advisories/GHSA-8", summary: "Malware", published_at: "2026-12-05T10:00:00Z", vulnerabilities: [{ package: { ecosystem: "npm", name: "@br-demo/date-utils" }, vulnerable_version_range: ">= 1.4.0, < 1.4.2" }] }]),
    ));
    const { advisory } = await findAdvisory("@br-demo/date-utils", "1.4.0");
    expect(advisory).toMatchObject({ badVersions: ["1.4.0"], badRanges: [">= 1.4.0, < 1.4.2"] });
  });
});

/**
 * Edge-case suite for Blast Radius.
 * Each test states the behavior we WANT. A failing test = a real bug or demo risk.
 * Tests tagged [BUG] failed against main at 7d2f9bc.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { handleMessage, openIncident, tick } from "../agent/lib/incident";
import { escalateOverdue, parseReply, resolveApproval } from "../agent/lib/approvals";
import { normalizePhone, parseOwners, setOwners } from "../agent/lib/owners";
import { MemoryStore, readIncident, setStore } from "../shared/state";
import { DryRunGitHub, setGitHub } from "../tools/fixers/github";
import { DryRunDevin, setDevin, type Devin } from "../tools/fixers/devin";
import { assessBuilds } from "../tools/scanner/ci";
import { scan } from "../tools/scanner/scan";
import { pinFiles } from "../tools/fixers/pin";
import { advisories } from "../fixtures/advisories";

const LEAD = "+15550000001";
const J1 = "+15550000002";
const J2 = "+15550000003";
const BACKUP = "+15550000004";
const PRIYA = "+15550000005";
const PKG = "@br-demo/date-utils";
const t0 = new Date("2026-12-05T19:00:00Z");
const at = (s: number) => new Date(t0.getTime() + s * 1000);
const read = (repo: string, path: string) => {
  try {
    return readFileSync(`demo/repos/${repo}/${path}`, "utf8");
  } catch {
    return null;
  }
};

let gh: DryRunGitHub;
function setup(devinMode = "ok", devinDelay = 0) {
  process.env.BLAST_DRY_RUN = "1";
  process.env.BLAST_OUTBOX_FILE = ".data/test-outbox.jsonl";
  delete process.env.KEIKI_API_KEY;
  delete process.env.ESCALATION_MS;
  setOwners(parseOwners(readFileSync("owners.yaml", "utf8")));
  setStore(new MemoryStore());
  gh = new DryRunGitHub("blast-radius-demo", read);
  setGitHub(gh);
  setDevin(new DryRunDevin(devinMode, devinDelay, (repo) => gh.registerPr(repo, `devin/br-fix-${repo}`, true).url));
}
const inc = async () => (await readIncident())!;
const refFor = async (kind: "merge" | "rotate", target: string) =>
  Object.values((await inc()).approvals).find((a) => a.kind === kind && a.target === target)!.ref;
const open = () => openIncident(LEAD, PKG, "1.4.1", t0);

/* ------------------------------------------------------------------ */
describe("1. Reply parsing: what judges actually type on a phone", () => {
  it.each([
    ["OK 1", "approve"],
    ["ok 1", "approve"],
    ["Ok!", "approve"],
    ["OK #1", "approve"],
    ["  ok   1  ", "approve"],
    ["Yes", "approve"],
    ["lgtm 1", "approve"],
    ["ship it", "approve"],
    ["Rotate 3", "approve"],
    ["NO 1", "refuse"],
    ["dont 1", "refuse"],
    ["Status", "status"],
    ["close", "close"],
    ["CLOSE.", "close"],
  ])("accepts %j", (text, action) => expect(parseReply(text).action).toBe(action));

  // Common phone inputs that currently fall through to "unclear".
  it("[BUG] 'OK12' (no space) is understood", () => expect(parseReply("OK12")).toMatchObject({ action: "approve", ref: 12 }));
  it("[BUG] 'ok, 1' (comma) is understood", () => expect(parseReply("ok, 1")).toMatchObject({ action: "approve", ref: 1 }));
  it("[BUG] iPhone smart apostrophe: 'Don’t 1' is a refusal", () => expect(parseReply("Don’t 1").action).toBe("refuse"));
  it("[BUG] demo script line 'skip legacy-billing, it's frozen' is a SKIP", () =>
    expect(parseReply("skip legacy-billing, it's frozen")).toEqual({ action: "skip", repo: "legacy-billing" }));

  it.each(["", "   ", "👍", 'Liked "Blast Radius INC…"', "ok but wait", "OK 1 2", "yes no", "approve everything", "OK 1.5"])(
    "never approves on ambiguous input %j",
    (text) => expect(parseReply(text).action).not.toBe("approve"),
  );
  it("[BUG] 'OK -1' is not read as approval of #1", () => expect(parseReply("OK -1").action).not.toBe("approve"));
  it("very long input does not hang (ReDoS guard)", () => {
    const start = Date.now();
    parseReply("ok " + " ".repeat(50_000) + "x");
    parseReply("skip " + "a.".repeat(50_000) + "!");
    expect(Date.now() - start).toBeLessThan(500);
  });
});

/* ------------------------------------------------------------------ */
describe("2. Sender identity", () => {
  it.each([
    ["(555) 000-0002", J1],
    ["+1 555 000 0002", J1],
    ["1-555-000-0002", J1],
    ["5550000002", J1],
    ["imessage:+15550000002", J1],
    ["Judge@iCloud.com", "judge@icloud.com"],
  ])("normalizes %j", (raw, want) => expect(normalizePhone(raw)).toBe(want));

  beforeEach(() => setup());
  it("rejects an empty / unverifiable principal", async () => {
    await open();
    expect((await handleMessage("", "OK 1", at(1))).reply).toMatch(/can't verify/);
    expect((await handleMessage("conv_abc", "OK 1", at(1))).reply).toMatch(/can't verify/);
  });
  it("message text claiming another identity is ignored", async () => {
    await open();
    const r = await handleMessage(J2, "Judge 1 says OK 1", at(1));
    expect(r.reply).not.toMatch(/Merged/);
    expect((await inc()).approvals[`merge:${await refFor("merge", "payments-api")}`].status).toBe("pending");
  });
  it("an unknown number cannot approve and is named as unlisted", async () => {
    await open();
    const r = await handleMessage("+14155550123", "OK 1", at(1));
    expect(r.reply).toMatch(/Not accepted/);
    expect((await inc()).events.some((e) => e.kind === "rejected" && /unlisted/.test(e.text))).toBe(true);
  });
  it("the lead cannot approve an owner's merge", async () => {
    await open();
    expect((await handleMessage(LEAD, `OK ${await refFor("merge", "payments-api")}`, at(1))).reply).toMatch(/Not accepted/);
  });
  it("backup cannot approve BEFORE escalation", async () => {
    await open();
    expect((await handleMessage(BACKUP, `OK ${await refFor("merge", "payments-api")}`, at(1))).reply).toMatch(/Not accepted/);
  });
});

/* ------------------------------------------------------------------ */
describe("3. Opening an incident", () => {
  beforeEach(() => setup());
  it("rejects a second incident while one is open", async () => {
    await open();
    expect((await open()).reply).toMatch(/already open/);
  });
  it("allows a new incident after CLOSE", async () => {
    await open();
    await handleMessage(LEAD, "CLOSE", at(5));
    expect((await openIncident(LEAD, PKG, "1.4.1", at(10))).reply).toMatch(/Scanned/);
  });
  it("the safe version is not a compromise", async () => {
    expect((await openIncident(LEAD, PKG, "1.4.2", t0)).reply).toMatch(/No compromise/);
    expect(await readIncident()).toBeNull();
  });
  it("[BUG] 'v1.4.1' (leading v) still matches the advisory", async () =>
    expect((await openIncident(LEAD, PKG, "v1.4.1", t0)).reply).toMatch(/Scanned/));
  it("[BUG] the backup lead who opens an incident can also CLOSE it", async () => {
    await openIncident(BACKUP, PKG, "1.4.1", t0);
    const r = await handleMessage(BACKUP, "CLOSE", at(5));
    expect(r.reply).toMatch(/CLOSED/);
  });
  it("[BUG] one corrupt lockfile does not crash the whole scan", async () => {
    gh = new DryRunGitHub("blast-radius-demo", (repo, path) => (repo === "docs-site" && path === "package-lock.json" ? "{ not json" : read(repo, path)));
    setGitHub(gh);
    const r = await open();
    expect(r.reply).toMatch(/Scanned 5 repos/);
    expect(r.reply).toMatch(/docs-site/); // reported as unverifiable/affected, not silently dropped
  });
  it("[BUG] a bad ESCALATION_MS env value does not crash open_incident", async () => {
    process.env.ESCALATION_MS = "30s";
    await expect(open()).resolves.toBeTruthy();
    delete process.env.ESCALATION_MS;
  });
});

/* ------------------------------------------------------------------ */
describe("4. Approvals and state transitions", () => {
  beforeEach(() => setup());
  it("two simultaneous OKs merge exactly once", async () => {
    await open();
    const ref = await refFor("merge", "payments-api");
    const [a, b] = await Promise.all([handleMessage(J1, `OK ${ref}`, at(1)), handleMessage(J1, `OK ${ref}`, at(1))]);
    expect([a.reply, b.reply].filter((r) => /^Merged/.test(r))).toHaveLength(1);
    expect([a.reply, b.reply].some((r) => /already/.test(r))).toBe(true);
  });
  it("PR number typed instead of approval ref is not silently accepted", async () => {
    await open();
    const prNumber = (await inc()).repos["payments-api"].pr!.number; // 12
    expect((await handleMessage(J1, `OK ${prNumber}`, at(1))).reply).toMatch(/No pending approval/);
  });
  it("[BUG] an owner who said NO can change their mind and approve", async () => {
    await open();
    const ref = await refFor("merge", "payments-api");
    await handleMessage(J1, `NO ${ref}`, at(1));
    expect((await handleMessage(J1, `OK ${ref}`, at(2))).reply).toMatch(/Merged/);
  });
  it("[BUG] a held merge shows as held in STATUS, not 'PR waiting on owner'", async () => {
    await open();
    await handleMessage(J1, `NO ${await refFor("merge", "payments-api")}`, at(1));
    const s = (await handleMessage(LEAD, "STATUS", at(2))).reply;
    expect(s).toMatch(/payments-api: .*held/i);
  });
  it("approval after CLOSE is refused, not executed", async () => {
    await open();
    const ref = await refFor("merge", "payments-api");
    await handleMessage(LEAD, "CLOSE", at(1));
    expect((await handleMessage(J1, `OK ${ref}`, at(2))).reply).toMatch(/No open incident/);
  });
  it("[BUG] a GitHub merge error replies to the owner instead of crashing the turn", async () => {
    await open();
    gh.merge = async () => {
      throw new Error("GitHub PUT merge -> 405: Pull Request is not mergeable");
    };
    const r = await handleMessage(J1, `OK ${await refFor("merge", "payments-api")}`, at(1)).catch((e) => ({ reply: `THREW: ${e}` }));
    expect(r.reply).not.toMatch(/^THREW/);
    expect((await inc()).repos["payments-api"].status).not.toBe("merged");
  });
});

/* ------------------------------------------------------------------ */
describe("5. Lead commands", () => {
  beforeEach(() => setup());
  it("SKIP an unknown repo lists the real ones", async () => {
    await open();
    expect((await handleMessage(LEAD, "skip nope-repo", at(1))).reply).toMatch(/No repo named nope-repo.*payments-api/);
  });
  it("SKIP cancels the pending merge and tells the owner", async () => {
    await open();
    const r = await handleMessage(LEAD, "SKIP legacy-billing", at(1));
    expect(r.sent.some((s) => s.to.phone === PRIYA && /skipped/.test(s.text))).toBe(true);
  });
  it("[BUG] SKIP after a repo is already merged does not erase 'fixed'", async () => {
    await open();
    await handleMessage(J1, `OK ${await refFor("merge", "payments-api")}`, at(1));
    await handleMessage(LEAD, "skip payments-api", at(2));
    expect((await inc()).repos["payments-api"].status).toBe("merged");
  });
  it("[BUG] SKIP a clean repo is not reported as 'still affected'", async () => {
    await open();
    await handleMessage(LEAD, "skip docs-site", at(1));
    expect((await handleMessage(LEAD, "STATUS", at(2))).reply).not.toMatch(/docs-site: skipped by lead \(still affected\)/);
  });
  it("[BUG] SKIP twice does not duplicate the repo", async () => {
    await open();
    await handleMessage(LEAD, "skip legacy-billing", at(1));
    await handleMessage(LEAD, "skip legacy-billing", at(2));
    expect((await inc()).skippedRepos).toEqual(["legacy-billing"]);
  });
  it("lead sending a bare 'yes' gets the command list, not an approval", async () => {
    await open();
    expect((await handleMessage(LEAD, "yes", at(1))).reply).toMatch(/Lead commands/);
  });
  it("owner cannot CLOSE or SKIP", async () => {
    await open();
    await handleMessage(J1, "CLOSE", at(1));
    await handleMessage(J1, "skip payments-api", at(1));
    const i = await inc();
    expect(i.status).toBe("open");
    expect(i.skippedRepos).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
describe("6. Escalation", () => {
  beforeEach(() => setup());
  it("no escalation before the deadline, exactly once after", async () => {
    await open();
    expect((await tick(at(170))).sent.filter((s) => s.to.phone === BACKUP)).toHaveLength(0);
    expect((await tick(at(181))).sent.filter((s) => s.to.phone === BACKUP).length).toBeGreaterThan(0);
    expect((await tick(at(240))).sent.filter((s) => s.to.phone === BACKUP)).toHaveLength(0);
  });
  it("original owner can still approve after escalation", async () => {
    await open();
    await tick(at(181));
    expect((await handleMessage(J2, `ROTATE ${await refFor("rotate", "NPM_TOKEN")}`, at(190))).reply).toMatch(/rotated/);
  });
  it("wrong sender after escalation names both owner and backup", async () => {
    await open();
    await tick(at(181));
    expect((await handleMessage(PRIYA, `ROTATE ${await refFor("rotate", "NPM_TOKEN")}`, at(190))).reply).toMatch(/Judge 2 or Sam/);
  });
  it("[BUG] an item whose CI already failed is not escalated to the backup as 'approve merge?'", async () => {
    setup("fail");
    await open();
    await tick(at(5)); // Devin fails -> fallback pin PR
    await tick(at(6)); // CI fails on the fallback
    const esc = await tick(at(400));
    expect(esc.sent.some((s) => s.to.phone === BACKUP && /auth-service/.test(s.text))).toBe(false);
  });
  it("[GAP] lead is re-pinged when the backup is also silent (roadmap: 'agent re-pings')", async () => {
    await open();
    await tick(at(181)); // first-wave escalations (+ Devin PR approval created)
    await tick(at(400)); // Devin PR approval escalates
    const later = await tick(at(1200)); // everyone silent for 15+ min
    expect(Object.values((await inc()).approvals).some((a) => a.status === "pending")).toBe(true);
    expect(later.sent.some((s) => s.to.phone === LEAD)).toBe(true);
  });
  it("an approval with no backup never escalates and does not throw", () => {
    const i = {
      id: "X", status: "open", openedAt: t0.toISOString(), lead: { name: "L", phone: LEAD }, advisory: {} as never, skippedRepos: [], repos: {}, secrets: {}, nextRef: 2, events: [],
      approvals: { "merge:1": { ref: 1, kind: "merge", target: "r", owner: { name: "o", phone: J1 }, approvers: [J1], requestedAt: t0.toISOString(), deadline: t0.toISOString(), status: "pending" } },
    } as never;
    expect(escalateOverdue(i, "L", at(999))).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
describe("7. Devin and CI robustness", () => {
  it("slow Devin falls back after DEVIN_TIMEOUT_MS", async () => {
    setup("slow");
    process.env.DEVIN_TIMEOUT_MS = "1000";
    await open();
    delete process.env.DEVIN_TIMEOUT_MS;
    const t = await tick(new Date(Date.now() + 60_000));
    expect(t.changes).toContain("auth-service: fallback");
  });
  it("[BUG] one transient Devin API error does NOT abandon the Devin session", async () => {
    setup("ok", 60_000);
    await open();
    let calls = 0;
    const flaky: Devin = {
      dryRun: true,
      create: async () => ({ sessionId: "s", url: "u", status: "running", pullRequests: [] }),
      get: async () => {
        calls++;
        throw new Error("Devin GET -> 502");
      },
    };
    setDevin(flaky);
    const t = await tick(at(10));
    expect(calls).toBe(1);
    expect(t.changes).not.toContain("auth-service: fallback");
    expect((await inc()).repos["auth-service"].status).toBe("fix_in_progress");
  });
  it("[BUG] a Devin PR URL with a trailing slash still resolves", async () => {
    setup();
    await open();
    setDevin({
      dryRun: true,
      create: async () => ({ sessionId: "s", url: "u", status: "running", pullRequests: [] }),
      get: async () => ({ sessionId: "s", url: "u", status: "exit", pullRequests: [gh.registerPr("auth-service", "devin/x", true).url + "/"] }),
    });
    const t = await tick(at(10)).catch((e) => ({ changes: [`THREW ${e}`] }));
    expect(t.changes.join()).toMatch(/Devin PR #\d+/);
  });
  it("[BUG] a GitHub outage in one repo still lets escalation run", async () => {
    setup();
    await open();
    gh.checks = async () => {
      throw new Error("GitHub -> 503");
    };
    const t = await tick(at(181)).catch(() => ({ sent: [] as { to: { phone: string } }[] }));
    expect(t.sent.some((s) => s.to.phone === BACKUP)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
describe("8. Scanner / CI window", () => {
  const adv = advisories[0];
  const b = (log: string | null, startedAt = "2026-12-05T10:00:00Z") => ({ repo: "r", id: "1", workflow: "ci", startedAt, log, secrets: ["S"] });
  it.each([
    ["+ @br-demo/date-utils@1.4.1", "ran_bad_version"],
    ["@br-demo/date-utils 1.4.1", "ran_bad_version"],
    ["@br-demo/date-utils v1.4.1", "ran_bad_version"],
    ["+ @br-demo/date-utils@1.4.10", "clean"],
    ["+ @br-demo/date-utils@1.4.2", "clean"],
    ["nothing relevant", "unverifiable"],
    ["", "unverifiable"],
  ])("log %j -> %s", (log, verdict) => expect(assessBuilds([b(log)], adv)[0].verdict).toBe(verdict));
  it("window bounds are inclusive", () => {
    expect(assessBuilds([b("x", adv.windowStart), b("x", adv.windowEnd)], adv)).toHaveLength(2);
    expect(assessBuilds([b("x", "2026-12-04T21:59:59Z")], adv)).toHaveLength(0);
  });
  it("[BUG] a build with an unparseable timestamp is treated as unverifiable, not dropped", () =>
    expect(assessBuilds([b("x", "yesterday")], adv)).toHaveLength(1));
  it("[BUG] a log that only mentions a look-alike package is not marked clean", () =>
    expect(assessBuilds([b("+ @br-demo/date-utils-extra@2.0.0")], adv)[0].verdict).not.toBe("clean"));
  it("a repo in owners.yaml with no lockfile is treated as affected (fail safe)", () => {
    const owners = parseOwners(readFileSync("owners.yaml", "utf8"));
    const r = scan(adv, [{ repo: "payments-api", lockfile: null }], [], owners, t0);
    expect(r.affectedRepos).toEqual(["payments-api"]);
  });
});

/* ------------------------------------------------------------------ */
describe("9. Pin fixer", () => {
  const lock = (v: string) =>
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { [PKG]: "^1.4.0" } },
        [`node_modules/${PKG}`]: { version: v, resolved: `https://r/${PKG}/-/date-utils-${v}.tgz`, integrity: "sha512-x" },
        [`node_modules/a/node_modules/${PKG}`]: { version: v },
      },
    });
  it("pins direct dep, every nested copy, and drops stale integrity", () => {
    const r = pinFiles({ packageJson: JSON.stringify({ dependencies: { [PKG]: "^1.4.0" } }), lockfile: lock("1.4.1"), pkg: PKG, badVersions: ["1.4.1"], safeVersion: "1.4.2" });
    expect(r.mode).toBe("direct");
    expect(r.lockfile).not.toContain('"1.4.1"');
    expect(r.lockfile).not.toContain("sha512-x");
    expect(r.lockfile).toContain("date-utils-1.4.2.tgz");
  });
  it("transitive only -> adds an override, keeps existing overrides", () => {
    const r = pinFiles({ packageJson: JSON.stringify({ overrides: { other: "1.0.0" } }), lockfile: lock("1.4.1"), pkg: PKG, badVersions: ["1.4.1"], safeVersion: "1.4.2" });
    expect(JSON.parse(r.packageJson).overrides).toEqual({ other: "1.0.0", [PKG]: "1.4.2" });
  });
  it("leaves already-safe copies alone", () => {
    const r = pinFiles({ packageJson: JSON.stringify({ dependencies: { [PKG]: "1.4.2" } }), lockfile: lock("1.4.0"), pkg: PKG, badVersions: ["1.4.1"], safeVersion: "1.4.2" });
    expect(r.lockfile).toContain('"1.4.0"');
  });
});

/* ------------------------------------------------------------------ */
describe("10. Demo-script consistency", () => {
  beforeEach(() => setup());
  it("[DEMO] scope numbers match what the presenter will say (script: 3 affected, 2 CI builds)", async () => {
    const r = (await open()).reply;
    expect(r).toMatch(/Affected: [^.]*/);
    const affected = r.match(/Affected: ([^\n]*)\./)![1].split(", ").length;
    const builds = Number(r.match(/Compromised CI builds: (\d+)/)![1]);
    expect({ affected, builds }).toEqual({ affected: 3, builds: 2 });
  });
  // The 3-minute default (see "6. Escalation") is the product setting; the demo sets ESCALATION_MS=30s (.env.example).
  it("[DEMO] demo escalation (ESCALATION_MS=30s) fires within the script's ~30s silent-owner window", async () => {
    process.env.ESCALATION_MS = "30s";
    await open();
    delete process.env.ESCALATION_MS;
    // Script: asks go out ~1:15, escalation expected by ~1:45.
    expect((await tick(at(45))).sent.some((s) => s.to.phone === BACKUP)).toBe(true);
  });
  it("full flow ends with CLOSED summary that counts fixes correctly", async () => {
    await open();
    await handleMessage(LEAD, "skip legacy-billing", at(1));
    await handleMessage(J1, `OK ${await refFor("merge", "payments-api")}`, at(2));
    await handleMessage(J1, `OK ${await refFor("merge", "web-storefront")}`, at(3));
    await handleMessage(J2, `ROTATE ${await refFor("rotate", "NPM_TOKEN")}`, at(4));
    await tick(at(30));
    await handleMessage(J2, `OK ${await refFor("merge", "auth-service")}`, at(40));
    const c = (await handleMessage(LEAD, "CLOSE", at(540))).reply;
    expect(c.match(/fixed \(merged\)/g)).toHaveLength(3);
    expect(c).toMatch(/NPM_TOKEN: rotated/);
    expect(c).toMatch(/Elapsed: 9 min/);
    expect(c).not.toMatch(/Waiting on/);
  });
});

/* ------------------------------------------------------------------ */
describe("11. Review follow-ups", () => {
  beforeEach(() => setup());
  it("a conditional skip is not an order", () => {
    expect(parseReply("skip payments-api, but only if CI fails").action).toBe("unclear");
    expect(parseReply("skip payments-api, after CI passes").action).toBe("unclear");
    expect(parseReply("skip legacy-billing - it's frozen")).toEqual({ action: "skip", repo: "legacy-billing" });
    expect(parseReply("skip legacy-billing because it was frozen after the migration")).toEqual({ action: "skip", repo: "legacy-billing" });
  });
  it("an unreadable lockfile gets no automatic PR", async () => {
    gh = new DryRunGitHub("blast-radius-demo", (repo, path) => (repo === "docs-site" && path === "package-lock.json" ? "{ not json" : read(repo, path)));
    setGitHub(gh);
    await open();
    const docs = (await inc()).repos["docs-site"];
    expect(docs.status).toBe("needs_human");
    expect(docs.pr).toBeUndefined();
  });
  it("an approved merge retries after a GitHub error mid-tick", async () => {
    await open();
    const real = gh.checks.bind(gh);
    let calls = 0;
    gh.checks = async (repo, sha) => {
      if (repo === "payments-api" && [1, 3].includes(++calls)) throw new Error("GitHub 502");
      return real(repo, sha);
    };
    const r = await handleMessage(J1, `OK ${await refFor("merge", "payments-api")}`, at(1));
    expect(r.reply).toMatch(/Approved/);
    await tick(at(2)); // CI success, then the merge's own check errors
    expect((await inc()).repos["payments-api"].status).not.toBe("merged");
    await tick(at(3));
    expect((await inc()).repos["payments-api"].status).toBe("merged");
  });
  it("a passing CI rerun lets the owner approve", async () => {
    setup("fail");
    await open();
    await tick(at(5)); // Devin fails -> fallback pin PR
    await tick(at(6)); // CI fails
    const real = gh.checks.bind(gh);
    gh.checks = async (repo, sha) => (repo === "auth-service" ? { state: "success" } : real(repo, sha));
    const t = await tick(at(7));
    expect(t.sent.some((s) => s.to.phone === J2 && /CI now passes/.test(s.text))).toBe(true);
    const r = await handleMessage(J2, `OK ${await refFor("merge", "auth-service")}`, at(8));
    expect(r.reply).toMatch(/Merged auth-service/);
  });
  it("an OK sent while CI is failing merges once a rerun passes", async () => {
    setup("fail");
    await open();
    await tick(at(5));
    await tick(at(6));
    const r = await handleMessage(J2, `OK ${await refFor("merge", "auth-service")}`, at(7));
    expect(r.reply).toMatch(/Not merged: CI failed/);
    const real = gh.checks.bind(gh);
    gh.checks = async (repo, sha) => (repo === "auth-service" ? { state: "success" } : real(repo, sha));
    await tick(at(8));
    expect((await inc()).repos["auth-service"].status).toBe("merged");
  });
});

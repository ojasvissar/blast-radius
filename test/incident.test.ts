import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { handleMessage, openIncident, tick } from "../agent/lib/incident";
import { parseOwners, setOwners } from "../agent/lib/owners";
import { MemoryStore, readIncident, setStore } from "../shared/state";
import { DryRunGitHub, setGitHub } from "../tools/fixers/github";
import { DryRunDevin, setDevin } from "../tools/fixers/devin";

const LEAD = "+15550000001";
const J1 = "+15550000002";
const J2 = "+15550000003";
const BACKUP = "+15550000004";
const PRIYA = "+15550000005";
const t0 = new Date("2026-12-05T19:00:00Z");
const at = (s: number) => new Date(t0.getTime() + s * 1000);

let gh: DryRunGitHub;
function setup(devinMode = "ok") {
  process.env.BLAST_DRY_RUN = "1";
  process.env.BLAST_OUTBOX_FILE = ".data/test-outbox.jsonl";
  delete process.env.KEIKI_API_KEY;
  setOwners(parseOwners(readFileSync("owners.yaml", "utf8")));
  setStore(new MemoryStore());
  gh = new DryRunGitHub("blast-radius-demo", (repo, path) => {
    try {
      return readFileSync(`demo/repos/${repo}/${path}`, "utf8");
    } catch {
      return null;
    }
  });
  setGitHub(gh);
  setDevin(new DryRunDevin(devinMode, 0, (repo) => gh.registerPr(repo, `devin/br-fix-${repo}`, true).url));
}

async function mergeRef(repo: string, pr: number) {
  return Object.values((await readIncident())!.approvals).find((a) => a.kind === "merge" && a.target === repo && a.prNumber === pr)!.ref;
}

describe("incident flow (dry run)", () => {
  beforeEach(() => setup());

  it("only the lead can open an incident", async () => {
    expect((await openIncident(J1, "@br-demo/date-utils", "1.4.1", t0)).reply).toMatch(/Only the incident lead/);
  });

  it("runs the full demo", async () => {
    const opened = await openIncident(LEAD, "@br-demo/date-utils", "1.4.1", t0);
    expect(opened.reply).toContain("Affected: payments-api, web-storefront (transitive), auth-service.");
    expect(opened.reply).toContain("legacy-billing run-77: log missing or expired; treated as compromised");
    expect(opened.reply).toContain("Exposed secrets: NPM_TOKEN");
    expect(opened.sent.map((s) => s.to.phone).sort()).toEqual([J1, J2, PRIYA]);
    const judge1Text = opened.sent.find((s) => s.to.phone === J1)!.text;
    expect(judge1Text).toContain("OK 1 ");
    expect(judge1Text).toContain("OK 2 ");

    expect((await handleMessage(J2, "OK 1", at(10))).reply).toMatch(/Not accepted.*Judge 1/);
    expect((await handleMessage(LEAD, "skip legacy-billing", at(15))).reply).toMatch(/Skipped legacy-billing/);

    const merged = await handleMessage(J1, "OK 1", at(20));
    expect(merged.reply).toBe("Merged payments-api #12. Thanks.");
    expect(merged.sent[0].to.phone).toBe(LEAD);

    expect((await handleMessage(J2, "ROTATE 4", at(25))).reply).toMatch(/NPM_TOKEN rotated/);
    expect((await handleMessage(J1, "maybe later", at(26))).reply).toMatch(/Reply OK/);

    const t = await tick(at(30));
    expect(t.changes).toContain("auth-service: Devin PR #15");
    const devinPr = (await readIncident())!.repos["auth-service"].pr!;
    expect((await handleMessage(J2, `OK ${await mergeRef("auth-service", devinPr.number)}`, at(40))).reply).toMatch(/Merged auth-service/);

    const esc = await tick(at(200));
    expect(esc.sent.map((s) => s.to.phone)).toContain(BACKUP);
    expect((await handleMessage(BACKUP, "OK 2", at(210))).reply).toMatch(/Merged web-storefront/);

    const closed = await handleMessage(LEAD, "CLOSE", at(300));
    expect(closed.reply).toContain("CLOSED");
    expect(closed.reply).toContain("payments-api: fixed (merged) #12");
    expect(closed.reply).toContain("legacy-billing: skipped by lead");
    expect(closed.reply).toContain("docs-site: clean");
    expect(closed.reply).toContain("NPM_TOKEN: rotated");
  });

  it("falls back to a pin PR when Devin fails and keeps it not fixed when CI fails", async () => {
    setup("fail");
    await openIncident(LEAD, "@br-demo/date-utils", "1.4.1", t0);
    const t = await tick(at(5));
    expect(t.changes).toContain("auth-service: fallback");
    const repo = (await readIncident())!.repos["auth-service"];
    expect(repo.status).toBe("needs_human");
    const t2 = await tick(at(6));
    expect([...t.sent, ...t2.sent].some((s) => s.to.phone === J2 && /CI failed/.test(s.text))).toBe(true);
    const approve = await handleMessage(J2, `OK ${await mergeRef("auth-service", repo.pr!.number)}`, at(10));
    expect(approve.reply).toMatch(/already cancelled \(CI failed/);
  });

  it("asks unverified senders to use a known number", async () => {
    await openIncident(LEAD, "@br-demo/date-utils", "1.4.1", t0);
    expect((await handleMessage("conv_abc", "OK 12", at(1))).reply).toMatch(/can't verify/);
  });
});

describe("merge safety", () => {
  it("does not merge a PR whose head changed after checks", async () => {
    setup("ok");
    await openIncident(LEAD, "@br-demo/date-utils", "1.4.1", t0);
    const repo = (await readIncident())!.repos["payments-api"];
    const prs = (gh as unknown as { prs: Map<string, { number: number; headSha: string }> }).prs;
    const checks = gh.checks.bind(gh);
    gh.checks = async (name, sha) => {
      const result = await checks(name, sha);
      for (const pr of prs.values()) if (pr.number === repo.pr!.number) pr.headSha = "dry-pass-pushed";
      return result;
    };
    const r = await handleMessage(J1, `OK ${await mergeRef("payments-api", repo.pr!.number)}`, at(5));
    expect(r.reply).toMatch(/changed after its checks/);
    expect((await readIncident())!.repos["payments-api"].status).toBe("awaiting_approval");
  });
});

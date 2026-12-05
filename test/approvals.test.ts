import { describe, expect, it } from "vitest";
import { escalateOverdue, parseReply, resolveApproval } from "../agent/lib/approvals";
import { normalizePhone } from "../agent/lib/owners";
import type { Incident } from "../shared/contracts";

const judge1 = { name: "Judge 1", phone: "+15550000002" };
const judge2 = { name: "Judge 2", phone: "+15550000003" };
const backup = { name: "Sam", phone: "+15550000004" };

function incident(): Incident {
  const now = new Date("2026-12-05T19:00:00Z");
  const deadline = new Date(now.getTime() + 180_000).toISOString();
  return {
    id: "INC-1",
    status: "open",
    openedAt: now.toISOString(),
    lead: { name: "Lead", phone: "+15550000001" },
    advisory: {} as Incident["advisory"],
    skippedRepos: [],
    repos: {},
    secrets: {},
    nextRef: 14,
    events: [],
    approvals: {
      "merge:12": { ref: 12, kind: "merge", target: "payments-api", owner: judge1, backup, approvers: [judge1.phone], requestedAt: now.toISOString(), deadline, status: "pending" },
      "merge:13": { ref: 13, kind: "merge", target: "web-storefront", owner: judge1, backup, approvers: [judge1.phone], requestedAt: now.toISOString(), deadline, status: "pending" },
      "rotate:1": { ref: 1, kind: "rotate", target: "NPM_TOKEN", owner: judge2, backup, approvers: [judge2.phone], requestedAt: now.toISOString(), deadline, status: "pending" },
    },
  };
}

describe("parseReply", () => {
  it.each([
    ["OK 12", { action: "approve", kind: "merge", ref: 12 }],
    ["ok #12.", { action: "approve", kind: "merge", ref: 12 }],
    ["approve 12", { action: "approve", kind: "merge", ref: 12 }],
    ["ROTATE 1", { action: "approve", kind: "rotate", ref: 1 }],
    ["rotate", { action: "approve", kind: "rotate", ref: undefined }],
    ["yes", { action: "approve", kind: "any", ref: undefined }],
    ["no 12", { action: "refuse", ref: 12 }],
    ["skip legacy-billing", { action: "skip", repo: "legacy-billing" }],
    ["CLOSE", { action: "close" }],
    ["status?", { action: "status" }],
  ])("%s", (text, expected) => expect(parseReply(text)).toEqual(expected));
  it.each(["maybe?", "ok but only after lunch 12", "sure why not", "👍", "Close after CI passes", "no problem", "skip legacy-billing once CI is green"])("unclear: %s", (text) =>
    expect(parseReply(text).action).toBe("unclear"));
});

describe("resolveApproval", () => {
  it("accepts the listed owner", () => {
    const inc = incident();
    const r = resolveApproval(inc, "(555) 000-0002", parseReply("OK 12"), judge1);
    expect(r.outcome).toBe("accepted");
    expect(inc.approvals["merge:12"].status).toBe("approved");
  });
  it("rejects a wrong sender", () => {
    const inc = incident();
    const r = resolveApproval(inc, judge2.phone, parseReply("OK 12"), judge2);
    expect(r.outcome).toBe("wrong_sender");
    expect(inc.approvals["merge:12"].status).toBe("pending");
    if (r.outcome === "wrong_sender") expect(r.message).toContain("Judge 1");
  });
  it("lead cannot approve a rotation", () => {
    const r = resolveApproval(incident(), "+15550000001", parseReply("ROTATE 1"));
    expect(r.outcome).toBe("wrong_sender");
  });
  it("asks for a number when ambiguous", () =>
    expect(resolveApproval(incident(), judge1.phone, parseReply("yes")).outcome).toBe("ambiguous"));
  it("bare approval works with one pending item", () =>
    expect(resolveApproval(incident(), judge2.phone, parseReply("rotate")).outcome).toBe("accepted"));
  it("rejects repeated approvals", () => {
    const inc = incident();
    resolveApproval(inc, judge1.phone, parseReply("OK 12"));
    expect(resolveApproval(inc, judge1.phone, parseReply("OK 12")).outcome).toBe("already_done");
  });
  it("unclear replies are not approvals", () =>
    expect(resolveApproval(incident(), judge1.phone, parseReply("maybe")).outcome).toBe("unclear"));
});

describe("escalation", () => {
  it("adds the backup after the deadline and lets them approve", () => {
    const inc = incident();
    expect(escalateOverdue(inc, "Lead", new Date("2026-12-05T19:01:00Z"))).toHaveLength(0);
    const out = escalateOverdue(inc, "Lead", new Date("2026-12-05T19:03:01Z"));
    expect(out.filter((o) => o.to.phone === backup.phone)).toHaveLength(3);
    expect(escalateOverdue(inc, "Lead", new Date("2026-12-05T19:04:00Z"))).toHaveLength(0);
    expect(resolveApproval(inc, backup.phone, parseReply("ROTATE 1")).outcome).toBe("accepted");
  });
});

it("normalizes phones", () => {
  expect(normalizePhone("(555) 000-0002")).toBe("+15550000002");
  expect(normalizePhone("+1 555 000 0002")).toBe("+15550000002");

});

describe("approval refs", () => {
  it("binds refs to one item even when two repos share a PR number", () => {
    const inc = incident();
    inc.approvals["merge:13"].prNumber = 7;
    inc.approvals["merge:12"].prNumber = 7;
    expect(resolveApproval(inc, judge1.phone, parseReply("OK 13")).approval?.target).toBe("web-storefront");
    expect(inc.approvals["merge:12"].status).toBe("pending");
  });

  it("NO <n> holds exactly the referenced item", () => {
    const inc = incident();
    expect(resolveApproval(inc, judge2.phone, parseReply("NO 1")).outcome).toBe("refused");
    expect(inc.approvals["rotate:1"].status).toBe("failed");
  });

  it("asks for the right verb when the ref is a different kind", () => {
    expect((resolveApproval(incident(), judge2.phone, parseReply("OK 1")) as { message: string }).message).toMatch(/ROTATE 1/);
  });
});

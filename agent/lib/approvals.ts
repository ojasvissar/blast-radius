import type { ApprovalRequest, Incident, Outbox, Person } from "../../shared/contracts";
import { normalizePhone } from "./owners";

export type Reply =
  | { action: "approve"; kind: "merge" | "rotate" | "any"; ref?: number }
  | { action: "refuse"; ref?: number }
  | { action: "skip"; repo: string }
  | { action: "close" }
  | { action: "status" }
  | { action: "unclear" };

// "OK12", "ok, 1" and "OK #1" are fine; "OK -1" is not (no "-" separator).
const APPROVE = /^(ok|okay|approve|approved|lgtm|merge|yes|yep|ship it)(?![a-z])[\s:#,]*(\d+)?[\s.!]*$/i;
const ROTATE = /^(rotate|rotated|approve rotate|ok rotate)(?![a-z])[\s:#,]*(\d+)?[\s.!]*$/i;
const REFUSE = /^(no|nope|reject|deny|hold|don'?t|do not)(?![a-z])[\s:#,]*(\d+)?[\s.!]*$/i;
// "skip legacy-billing, it's frozen": a reason after a comma/colon/dash or "because" is allowed.
// A reason may not defer or condition the order: "skip x, after CI passes" / "skip x, but only if CI fails".
const DEFERRED = /^(?:if|unless|until|after|once|when|only|but|maybe|later|not yet|tomorrow)\b/i;
function isConditional(rest: string) {
  const reason = rest.replace(/^[\s,;:.!-]+/, "");
  return DEFERRED.test(reason) || /\b(?:if|unless)\b/i.test(reason);
}
const SKIP = /^skip\s+([a-z0-9_-]+(?:\.[a-z0-9_-]+)*?)(?:[\s.!]*$|\s*[,;:]\s.*$|\s+(?:-|because|since|as|it'?s)\s.*$)/i;

/** Strict parser: anything it can't map to exactly one action is "unclear". */
export function parseReply(raw: string): Reply {
  const text = raw.trim().replace(/\s+/g, " ").replace(/[\u2018\u2019\u02bc]/g, "'");
  if (/^close[\s.!]*$/i.test(text)) return { action: "close" };
  if (/^status\??$/i.test(text)) return { action: "status" };
  let m = text.match(ROTATE);
  if (m) return { action: "approve", kind: "rotate", ref: m[2] ? Number(m[2]) : undefined };
  m = text.match(APPROVE);
  if (m) return { action: "approve", kind: m[2] ? "merge" : "any", ref: m[2] ? Number(m[2]) : undefined };
  m = text.match(REFUSE);
  if (m) return { action: "refuse", ref: m[2] ? Number(m[2]) : undefined };
  m = text.match(SKIP);
  // A conditional ("skip x, but only if CI fails") is not an order; ask instead of acting.
  if (m && !isConditional(text.slice(m[1].length + 5))) return { action: "skip", repo: m[1].toLowerCase() };
  return { action: "unclear" };
}

/** Pending, or held by its owner (who may still change their mind). */
export function open(a: ApprovalRequest) {
  return a.status === "pending" || a.status === "held";
}

export function approvalKey(kind: ApprovalRequest["kind"], ref: number) {
  return `${kind}:${ref}`;
}

export type Resolution =
  | { outcome: "accepted"; approval: ApprovalRequest }
  | { outcome: "refused"; approval: ApprovalRequest }
  | { outcome: "wrong_sender"; approval: ApprovalRequest; message: string }
  | { outcome: "not_found" | "ambiguous" | "already_done" | "unclear"; message: string; approval?: ApprovalRequest };

/** Checks an owner reply against pending approvals. The sender comes from the channel, never from message text. */
export function resolveApproval(incident: Incident, senderRaw: string, reply: Reply, sender?: Person, now = new Date()): Resolution {
  const phone = normalizePhone(senderRaw);
  const approvals = Object.values(incident.approvals);
  if (reply.action !== "approve" && reply.action !== "refuse") {
    return { outcome: "unclear", message: "Reply OK <#> to approve a fix, ROTATE <#> to approve a secret rotation, or NO <#> to hold it." };
  }

  let candidates: ApprovalRequest[];
  if (reply.ref === undefined) {
    candidates = approvals.filter((a) => open(a) && a.approvers.includes(phone) && (reply.action === "refuse" || reply.kind === "any" || reply.kind === a.kind));
    if (candidates.length === 0) return { outcome: "not_found", message: "You have no pending approvals in this incident." };
    if (candidates.length > 1) {
      const list = candidates.map((a) => (a.kind === "merge" ? `OK ${a.ref} (${a.target})` : `ROTATE ${a.ref} (${a.target})`)).join(", ");
      return { outcome: "ambiguous", message: `You have more than one pending item. Reply with the number: ${list}.` };
    }
  } else {
    candidates = approvals.filter((a) => a.ref === reply.ref);
    if (candidates.length === 0) {
      const byPr = approvals.find((a) => a.kind === "merge" && a.prNumber === reply.ref && open(a) && a.approvers.includes(phone));
      const hint = byPr ? ` #${reply.ref} is the ${byPr.target} PR number; reply OK ${byPr.ref} to approve it.` : "";
      return { outcome: "not_found", message: `No pending approval #${reply.ref} in this incident.${hint}` };
    }
    const a = candidates[0];
    if (reply.action === "approve" && reply.kind !== "any" && reply.kind !== a.kind) {
      return { outcome: "unclear", approval: a, message: `#${a.ref} is ${a.kind === "merge" ? `the ${a.target} fix; reply OK ${a.ref}` : `the ${a.target} rotation; reply ROTATE ${a.ref}`}.` };
    }
  }

  const approval = candidates[0];
  if (!open(approval) || (approval.status === "held" && reply.action === "refuse")) return { outcome: "already_done", approval, message: `#${approval.ref} (${approval.target}) is already ${approval.status}${approval.result ? ` (${approval.result})` : ""}.` };
  if (!approval.approvers.includes(phone)) {
    const who = approval.escalatedAt && approval.backup ? `${approval.owner.name} or ${approval.backup.name}` : approval.owner.name;
    return {
      outcome: "wrong_sender",
      approval,
      message: `Not accepted: ${approval.kind === "merge" ? "merging" : "rotating"} ${approval.target} needs approval from ${who}, the listed owner in owners.yaml.`,
    };
  }
  if (reply.action === "refuse") {
    approval.status = "held";
    approval.result = `held by ${sender?.name ?? "an unlisted number"}`;
    return { outcome: "refused", approval };
  }
  approval.status = "approved";
  approval.result = undefined;
  approval.approvedBy = sender ?? { name: "an unlisted number", phone };
  approval.approvedAt = now.toISOString();
  return { outcome: "accepted", approval };
}

/**
 * Moves silent approvals to the backup contact. If the backup is silent for another escalation window too,
 * re-pings the lead (once per window) so nothing stalls unseen. Returns messages to send.
 */
export function escalateOverdue(incident: Incident, leadName: string, now = new Date()): Outbox[] {
  const out: Outbox[] = [];
  const stalled: ApprovalRequest[] = [];
  for (const a of Object.values(incident.approvals)) {
    const pr = a.kind === "merge" ? incident.repos[a.target]?.pr : undefined;
    if (pr && pr.number === a.prNumber && pr.ci === "failure") continue; // nothing to approve until a rerun passes
    if (a.status === "pending" && a.escalatedAt) {
      const wait = Math.max(0, Date.parse(a.deadline) - Date.parse(a.requestedAt));
      if (now.getTime() - Date.parse(a.leadPingedAt ?? a.escalatedAt) >= wait) stalled.push(a);
      continue;
    }
    if (a.status !== "pending" || a.escalatedAt || Date.parse(a.deadline) > now.getTime() || !a.backup) continue;
    a.escalatedAt = now.toISOString();
    if (!a.approvers.includes(a.backup.phone)) a.approvers.push(a.backup.phone);
    const what = a.kind === "merge" ? `merge the fix for ${a.target}` : `rotate ${a.target}`;
    const verb = a.kind === "merge" ? `OK ${a.ref}` : `ROTATE ${a.ref}`;
    out.push({
      to: a.backup,
      reason: `escalation:${a.kind}:${a.ref}`,
      text: `Blast Radius incident ${incident.id}: ${a.owner.name} hasn't answered. You're the backup. Approve to ${what}? Reply ${verb}.`,
    });
    out.push({
      to: incident.lead,
      reason: `escalation-notice:${a.kind}:${a.ref}`,
      text: `${a.owner.name} silent on #${a.ref} (${a.target}). Escalated to backup ${a.backup.name}.`,
    });
  }
  if (stalled.length) {
    for (const a of stalled) a.leadPingedAt = now.toISOString();
    const list = stalled.map((a) => `#${a.ref} ${a.target} (${a.owner.name}${a.backup ? `/${a.backup.name}` : ""})`).join(", ");
    out.push({ to: incident.lead, reason: "lead-reping", text: `${incident.id}: still no answer from owner or backup on ${list}. Chase them, or reply SKIP <repo>.` });
  }
  void leadName;
  return out;
}

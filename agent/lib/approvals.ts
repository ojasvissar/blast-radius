import type { ApprovalRequest, Incident, Outbox, Person } from "../../shared/contracts";
import { normalizePhone } from "./owners";

export type Reply =
  | { action: "approve"; kind: "merge" | "rotate" | "any"; ref?: number }
  | { action: "refuse"; ref?: number }
  | { action: "skip"; repo: string }
  | { action: "close" }
  | { action: "status" }
  | { action: "unclear" };

const APPROVE = /^(ok|okay|approve|approved|lgtm|merge|yes|yep|ship it)\b[\s:#-]*(\d+)?[\s.!]*$/i;
const ROTATE = /^(rotate|rotated|approve rotate|ok rotate)\b[\s:#-]*(\d+)?[\s.!]*$/i;
const REFUSE = /^(no|nope|reject|deny|hold|don'?t|do not)\b[\s:#-]*(\d+)?/i;
const SKIP = /^skip\s+([a-z0-9._-]+)/i;

/** Strict parser: anything it can't map to exactly one action is "unclear". */
export function parseReply(raw: string): Reply {
  const text = raw.trim().replace(/\s+/g, " ");
  if (/^close\b/i.test(text)) return { action: "close" };
  if (/^status\??$/i.test(text)) return { action: "status" };
  let m = text.match(ROTATE);
  if (m) return { action: "approve", kind: "rotate", ref: m[2] ? Number(m[2]) : undefined };
  m = text.match(APPROVE);
  if (m) return { action: "approve", kind: m[2] ? "merge" : "any", ref: m[2] ? Number(m[2]) : undefined };
  m = text.match(REFUSE);
  if (m) return { action: "refuse", ref: m[2] ? Number(m[2]) : undefined };
  m = text.match(SKIP);
  if (m) return { action: "skip", repo: m[1].toLowerCase() };
  return { action: "unclear" };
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
    return { outcome: "unclear", message: "Reply OK <PR#> to approve a fix, ROTATE <#> to approve a secret rotation, or NO <#> to hold it." };
  }

  let candidates: ApprovalRequest[];
  if (reply.ref === undefined) {
    candidates = approvals.filter((a) => a.status === "pending" && a.approvers.includes(phone) && (reply.action === "refuse" || reply.kind === "any" || reply.kind === a.kind));
    if (candidates.length === 0) return { outcome: "not_found", message: "You have no pending approvals in this incident." };
    if (candidates.length > 1) {
      const list = candidates.map((a) => (a.kind === "merge" ? `OK ${a.ref} (${a.target})` : `ROTATE ${a.ref} (${a.target})`)).join(", ");
      return { outcome: "ambiguous", message: `You have more than one pending item. Reply with the number: ${list}.` };
    }
  } else {
    const kinds = reply.action === "approve" && reply.kind !== "any" ? [reply.kind] : (["merge", "rotate"] as const);
    candidates = kinds.map((k) => incident.approvals[approvalKey(k, reply.ref!)]).filter(Boolean) as ApprovalRequest[];
    if (candidates.length === 0) return { outcome: "not_found", message: `No pending approval #${reply.ref} in this incident.` };
    if (candidates.length > 1) candidates = candidates.filter((a) => a.approvers.includes(phone));
    if (candidates.length !== 1) return { outcome: "ambiguous", message: `#${reply.ref} matches more than one item; reply OK ${reply.ref} for the PR or ROTATE ${reply.ref} for the secret.` };
  }

  const approval = candidates[0];
  if (approval.status !== "pending") return { outcome: "already_done", approval, message: `#${approval.ref} (${approval.target}) is already ${approval.status}.` };
  if (!approval.approvers.includes(phone)) {
    const who = approval.escalatedAt && approval.backup ? `${approval.owner.name} or ${approval.backup.name}` : approval.owner.name;
    return {
      outcome: "wrong_sender",
      approval,
      message: `Not accepted: ${approval.kind === "merge" ? "merging" : "rotating"} ${approval.target} needs approval from ${who}, the listed owner in owners.yaml.`,
    };
  }
  if (reply.action === "refuse") {
    approval.status = "failed";
    approval.result = `held by ${sender?.name ?? phone}`;
    return { outcome: "refused", approval };
  }
  approval.status = "approved";
  approval.approvedBy = sender ?? { name: phone, phone };
  approval.approvedAt = now.toISOString();
  return { outcome: "accepted", approval };
}

/** Moves silent approvals to the backup contact. Returns messages to send. */
export function escalateOverdue(incident: Incident, leadName: string, now = new Date()): Outbox[] {
  const out: Outbox[] = [];
  for (const a of Object.values(incident.approvals)) {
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
  void leadName;
  return out;
}

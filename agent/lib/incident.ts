import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Advisory, ApprovalRequest, Incident, Outbox, Person, RepoState } from "../../shared/contracts";
import { config } from "../../shared/config";
import { sendAll, type Delivery } from "../../shared/notify";
import { logEvent, readIncident, replaceIncident, updateIncident } from "../../shared/state";
import { advisories } from "../../fixtures/advisories";
import { builds } from "../../fixtures/ci/builds";
import { scan, type RepoFiles } from "../../tools/scanner/scan";
import { findPackage, parsePackageLock } from "../../tools/scanner/lockfile";
import { affects, githubMalwareFor, type FeedAdvisory } from "../../tools/watcher/feeds";
import { assessRisk } from "../../tools/risk/score";
import { isMalicious, queryOsv } from "../../tools/scanner/osv";
import { pinFiles } from "../../tools/fixers/pin";
import { DryRunGitHub, github as githubClient } from "../../tools/fixers/github";
import { devin as devinClient, devinPrompt, DryRunDevin, TERMINAL } from "../../tools/fixers/devin";
import { rotateActionsSecret } from "../../tools/secrets/rotate";
import { approvalKey, escalateOverdue, open, parseReply, resolveApproval } from "./approvals";
import { loadOwners, normalizePhone, personByPhone } from "./owners";

export interface Result {
  reply: string;
  sent: Delivery[];
}

function demoFile(repo: string, path: string): string | null {
  const file = resolve(process.env.DEMO_REPOS_DIR || "demo/repos", repo, path);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

function gh() {
  return githubClient(demoFile);
}

function devin() {
  return devinClient((repo) => {
    const g = gh();
    return g instanceof DryRunGitHub ? g.registerPr(repo, `devin/br-fix-${repo}`, true).url : "";
  });
}

/** Rebuilds in-memory dry-run state after a restart. */
function hydrate(incident: Incident) {
  const g = gh();
  if (g instanceof DryRunGitHub) {
    g.hydrate(Object.values(incident.repos).flatMap((r) => (r.pr ? [{ repo: r.repo, number: r.pr.number, branch: r.pr.branch, headSha: r.pr.headSha ?? "" }] : [])));
  }
  const d = devin();
  if (d instanceof DryRunDevin) for (const r of Object.values(incident.repos)) if (r.devin) d.rememberStart(r.devin.sessionId, r.devin.startedAt);
}

export function senderPhone(principal: string | undefined | null): string | undefined {
  if (!principal) return undefined;
  const phone = normalizePhone(principal);
  return /^\+\d{8,15}$/.test(phone) || phone.includes("@") ? phone : undefined;
}

/** GitHub gives a range, not a version list: every version in our lockfiles that the advisory covers is bad. */
async function versionsInRange(advisory: FeedAdvisory, pkg: string, reported: string): Promise<string[]> {
  const found = new Set([reported]);
  for (const r of await loadRepos().catch(() => [])) {
    if (!r.lockfile) continue;
    try {
      for (const o of findPackage(parsePackageLock(r.lockfile, r.repo), pkg)) {
        if (advisory.packages.some((p) => affects(p, o.version))) found.add(o.version);
      }
    } catch {
      // unreadable lockfiles are reported by the scan itself
    }
  }
  return [...found];
}

export async function findAdvisory(pkg: string, rawVersion?: string): Promise<{ advisory?: Advisory; osv?: string[] }> {
  const version = rawVersion?.trim().replace(/^[v=]+/i, "") || undefined;
  const staged = advisories.find((a) => a.package === pkg && (!version || a.badVersions.includes(version)));
  if (staged) return { advisory: staged };
  if (!version) return {};
  const vulns = await queryOsv(pkg, version).catch(() => []);
  const mal = vulns.filter(isMalicious);
  const now = new Date();
  if (!mal.length) {
    const gh = (await githubMalwareFor(pkg, version).catch(() => []))[0];
    if (!gh) return { osv: vulns.map((v) => v.id) };
    return {
      osv: vulns.map((v) => v.id),
      advisory: { id: gh.id, ecosystem: "npm", package: pkg, badVersions: await versionsInRange(gh, pkg, version), safeVersion: "", windowStart: gh.published || new Date(now.getTime() - 7 * 86400_000).toISOString(), windowEnd: now.toISOString(), summary: gh.summary, source: "github", references: [gh.url] },
    };
  }
  return {
    osv: mal.map((v) => v.id),
    advisory: {
      id: mal[0].id,
      ecosystem: "npm",
      package: pkg,
      badVersions: [version],
      safeVersion: "",
      windowStart: mal[0].published ?? new Date(now.getTime() - 7 * 86400_000).toISOString(),
      windowEnd: now.toISOString(),
      summary: mal[0].summary ?? "Malicious package (OSV)",
      source: "osv",
    },
  };
}

export async function loadRepos(): Promise<Array<RepoFiles & { packageJson: string | null }>> {
  const names = Object.keys(loadOwners().repos);
  return Promise.all(
    names.map(async (repo) => {
      const [lock, pkg] = await Promise.all([gh().getFile(repo, "package-lock.json"), gh().getFile(repo, "package.json")]);
      return { repo, lockfile: lock?.content ?? null, packageJson: pkg?.content ?? null };
    }),
  );
}

const fmt = (list: string[]) => (list.length ? list.join(", ") : "none");
const deadline = (now: Date) => new Date(now.getTime() + config().escalationMs).toISOString();

function request(incident: Incident, kind: ApprovalRequest["kind"], target: string, owner: Person, backup: Person | undefined, now: Date, prNumber?: number) {
  const ref = incident.nextRef++;
  const a: ApprovalRequest = { ref, kind, target, prNumber, owner, backup, approvers: [owner.phone], requestedAt: now.toISOString(), deadline: deadline(now), status: "pending" };
  incident.approvals[approvalKey(kind, ref)] = a;
  return a;
}

function approvalLine(a: ApprovalRequest, incident: Incident) {
  if (a.kind === "rotate") {
    const s = incident.secrets[a.target];
    return `${a.target} ran in compromised CI builds of ${fmt(s?.repos ?? [])}. Reply ROTATE ${a.ref} to rotate it.`;
  }
  const r = incident.repos[a.target];
  return `Reply OK ${a.ref} to merge the ${a.target} fix once CI is green (${r?.pr?.url ?? "PR pending"}).`;
}

/** One text per person so owners are contacted in parallel without tripping per-contact send limits. */
function groupByPerson(items: Array<{ to: Person; line: string }>, header: string): Outbox[] {
  const byPhone = new Map<string, { to: Person; lines: string[] }>();
  for (const { to, line } of items) {
    const entry = byPhone.get(to.phone) ?? { to, lines: [] };
    entry.lines.push(line);
    byPhone.set(to.phone, entry);
  }
  return [...byPhone.values()].map(({ to, lines }) => ({ to, reason: "owner-request", text: `${header}\n${lines.map((l) => `- ${l}`).join("\n")}` }));
}

async function openPinPr(incident: Incident, repo: string, files: { packageJson: string | null; lockfile: string | null }, source: "pin" | "devin" = "pin") {
  const a = incident.advisory;
  if (!files.packageJson || !files.lockfile) throw new Error(`${repo} has no package.json/package-lock.json`);
  const pinned = pinFiles({ packageJson: files.packageJson, lockfile: files.lockfile, pkg: a.package, badVersions: a.badVersions, safeVersion: a.safeVersion });
  const pr = await gh().openPr({
    repo,
    branch: `br/${incident.id.toLowerCase()}-pin-${a.package.replace(/[@/]/g, "-").replace(/^-/, "")}`,
    title: `fix: pin ${a.package} to ${a.safeVersion} (${a.id})`,
    message: `fix: pin ${a.package} to ${a.safeVersion}`,
    body: `Blast Radius incident ${incident.id}.\n\n${a.package}@${a.badVersions.join(", ")} is compromised (${a.id}). This ${pinned.mode === "direct" ? "pins the direct dependency" : "adds an npm override"} to ${a.safeVersion}.\n\nMerges only after the repo owner approves by text and CI passes.`,
    files: { "package.json": pinned.packageJson, "package-lock.json": pinned.lockfile },
  });
  return { ...pr, ci: "pending" as const, source };
}

export async function openIncident(principal: string, pkg: string, version?: string, now = new Date()): Promise<Result> {
  const owners = loadOwners();
  const phone = senderPhone(principal);
  if (phone !== owners.lead.phone && phone !== owners.backup?.phone) {
    return { reply: "Only the incident lead in owners.yaml can open an incident.", sent: [] };
  }
  const existing = await readIncident();
  if (existing?.status === "open") return { reply: `Incident ${existing.id} is already open. Text STATUS, SKIP <repo> or CLOSE.`, sent: [] };

  const { advisory, osv } = await findAdvisory(pkg, version);
  if (!advisory) {
    return { reply: `No compromise on record for ${pkg}${version ? `@${version}` : ""} (staged feed + OSV${osv?.length ? `: ${osv.join(", ")}` : ""}). Send the exact version if you have it.`, sent: [] };
  }

  const repos = await loadRepos();
  const report = scan(advisory, repos, builds, owners, now);
  const risk = assessRisk(report, repos);
  const id = `INC-${now.toISOString().slice(0, 10).replace(/-/g, "")}-${String(now.getTime() % 1000).padStart(3, "0")}`;
  const incident: Incident = {
    id,
    status: "open",
    openedAt: now.toISOString(),
    lead: personByPhone(owners, phone!) ?? owners.lead,
    leadConversation: principal,
    advisory,
    scope: report,
    skippedRepos: [],
    repos: {},
    secrets: {},
    approvals: {},
    nextRef: 1,
    events: [],
  };
  logEvent(incident, "opened", `${advisory.package}@${advisory.badVersions.join(",")} reported by ${incident.lead.name}`, now);
  logEvent(incident, "scope", `${report.affectedRepos.length}/${report.scannedRepos.length} repos affected; ${report.compromisedBuilds.length} CI builds; secrets ${fmt(report.exposedSecrets)}`, now);

  const asks: Array<{ to: Person; line: string }> = [];
  const lines: string[] = [];
  for (const f of report.findings) {
    const cfg = owners.repos[f.repo];
    const state: RepoState = { repo: f.repo, owner: cfg.owner.name, status: f.affected ? "affected" : "clean", fixStrategy: f.fixStrategy };
    incident.repos[f.repo] = state;
    if (!f.affected || !advisory.safeVersion) continue;
    if (f.versions.some((v) => v.startsWith("unknown"))) {
      state.status = "needs_human";
      state.note = "lockfile unreadable; no automatic fix";
      logEvent(incident, "error", `${f.repo}: ${state.note}`, now);
      continue;
    }
    const files = repos.find((r) => r.repo === f.repo)!;
    try {
      if (f.fixStrategy === "devin") {
        const s = await devin().create({
          repo: f.repo,
          title: `Blast Radius ${id}: fix ${f.repo}`,
          prompt: devinPrompt(config().githubOrg, f.repo, advisory.package, advisory.safeVersion, advisory.badVersions),
        });
        state.status = "fix_in_progress";
        state.devin = { sessionId: s.sessionId, url: s.url, status: s.status, startedAt: now.toISOString(), deadline: new Date(now.getTime() + config().devinTimeoutMs).toISOString() };
        logEvent(incident, "devin", `${f.repo}: Devin session ${s.url}`, now);
      } else {
        state.pr = await openPinPr(incident, f.repo, files);
        state.status = "awaiting_approval";
        const a = request(incident, "merge", f.repo, cfg.owner, cfg.backup ?? owners.backup, now, state.pr.number);
        asks.push({ to: cfg.owner, line: approvalLine(a, incident) });
        logEvent(incident, "pr", `${f.repo}: opened ${state.pr.url}`, now);
      }
    } catch (error) {
      state.status = "needs_human";
      state.note = String(error).slice(0, 200);
      logEvent(incident, "error", `${f.repo}: ${state.note}`, now);
    }
    if (cfg.frozen) state.note = "repo is frozen; lead may SKIP it";
  }

  for (const name of report.exposedSecrets) {
    const cfg = owners.secrets[name];
    const exposedIn = report.compromisedBuilds.filter((b) => b.secrets.includes(name)).map((b) => b.repo);
    const reposForSecret = [...new Set([...(cfg?.repos ?? []), ...exposedIn])];
    incident.secrets[name] = { name, owner: cfg?.owner.name ?? "unknown", repos: [...new Set(exposedIn)], status: "exposed" };
    if (!cfg) continue;
    incident.secrets[name].repos = reposForSecret;
    incident.secrets[name].status = "awaiting_approval";
    const a = request(incident, "rotate", name, cfg.owner, cfg.backup ?? owners.backup, now);
    asks.push({ to: cfg.owner, line: approvalLine(a, incident) });
  }

  const affected = report.findings.filter((f) => f.affected);
  const frozen = affected.filter((f) => owners.repos[f.repo]?.frozen).map((f) => f.repo);
  const active = affected.filter((f) => !frozen.includes(f.repo));
  lines.push(`${id}: ${advisory.package}@${advisory.badVersions.join(", ")} (${advisory.id}${advisory.source === "osv" ? ", OSV" : advisory.source === "github" ? ", GitHub" : ""})`);
  lines.push(`Scanned ${report.scannedRepos.length} repos + CI. Affected: ${active.map((f) => `${f.repo}${f.direct ? "" : " (transitive)"}`).join(", ") || "none"}.`);
  if (frozen.length) lines.push(`Also affected, frozen: ${frozen.join(", ")}. Reply SKIP <repo> to leave it.`);
  const unverifiable = report.compromisedBuilds.filter((b) => b.verdict === "unverifiable");
  const ranBad = report.compromisedBuilds.length - unverifiable.length;
  lines.push(`Compromised CI builds: ${ranBad} ran the bad version${unverifiable.length ? `; ${unverifiable.length} more treated as compromised (${unverifiable.map((b) => `${b.repo} ${b.buildId}: ${b.reason}`).join("; ")})` : ""}.`);
  lines.push(`Exposed secrets: ${fmt(report.exposedSecrets)}.`);
  const prs = affected.map((f) => incident.repos[f.repo]).filter((r) => r.pr);
  if (prs.length) lines.push(`Pin PRs: ${prs.map((r) => `${r.repo} #${r.pr!.number}`).join(", ")}.`);
  const dv = affected.map((f) => incident.repos[f.repo]).filter((r) => r.devin);
  if (dv.length) lines.push(`Devin is fixing ${dv.map((r) => r.repo).join(", ")} (breaking API change).`);
  if (!advisory.safeVersion) lines.push("No safe version known, so no fix PRs; scope only.");
  const owed = [...new Set(asks.map((a) => a.to.name))];
  if (owed.length) lines.push(`Texting owners now: ${owed.join(", ")}.`);
  if (risk.nextTargets[0]) lines.push(`Next likely target: ${risk.nextTargets[0].package} (${risk.nextTargets[0].reason}).`);
  lines.push("Reply STATUS anytime, CLOSE when done.");

  const out = groupByPerson(asks, `Blast Radius ${id}: ${advisory.package}@${advisory.badVersions.join(", ")} is compromised. You own:`);
  await replaceIncident(incident);
  const sent = await sendAll(out, owners.lead);
  return { reply: lines.join("\n"), sent };
}

async function executeApproval(incident: Incident, a: ApprovalRequest, now: Date): Promise<{ reply: string; out: Outbox[] }> {
  const out: Outbox[] = [];
  if (a.kind === "rotate") {
    const secret = incident.secrets[a.target];
    try {
      const r = await rotateActionsSecret(a.target, secret.repos);
      secret.status = "rotated";
      secret.rotatedAt = now.toISOString();
      a.status = "executed";
      a.result = `rotated in ${fmt(r.repos)}${r.dryRun ? " (dry run)" : ""}`;
      logEvent(incident, "rotated", `${a.target} rotated after ${a.approvedBy?.name} approved`, now);
      out.push({ to: incident.lead, reason: "lead-update", text: `${a.approvedBy?.name} approved. ${a.target} rotated in ${fmt(r.repos)}.` });
      return { reply: `Done. ${a.target} rotated in ${fmt(r.repos)}.`, out };
    } catch (error) {
      a.status = "failed";
      a.result = String(error).slice(0, 200);
      logEvent(incident, "error", `${a.target} rotation failed: ${a.result}`, now);
      return { reply: `Rotation of ${a.target} failed: ${a.result}. Lead notified.`, out: [{ to: incident.lead, reason: "lead-update", text: `Rotation of ${a.target} FAILED: ${a.result}` }] };
    }
  }
  const repo = incident.repos[a.target];
  return { reply: await tryMerge(incident, repo, a, now, out), out };
}

async function tryMerge(incident: Incident, repo: RepoState, a: ApprovalRequest, now: Date, out: Outbox[]): Promise<string> {
  if (!repo.pr) return `${repo.repo} has no PR yet.`;
  let checks: Awaited<ReturnType<ReturnType<typeof gh>["checks"]>>;
  try {
    checks = await gh().checks(repo.repo, repo.pr.headSha ?? "");
  } catch (error) {
    logEvent(incident, "error", `${repo.repo} #${repo.pr.number}: CI check failed, will retry: ${String(error).slice(0, 120)}`, now);
    return `Approved. Couldn't reach GitHub to check ${repo.repo} #${repo.pr.number}; it merges on the next check once CI passes.`;
  }
  repo.pr.ci = checks.state === "pending" ? "pending" : checks.state;
  if (checks.state === "pending") return `Approved. ${repo.repo} #${repo.pr.number} merges as soon as CI passes.`;
  if (checks.state === "failure") {
    repo.status = "ci_failed";
    repo.pr.failingCheck = checks.failing;
    a.result = `CI failed (${checks.failing}); merges if a rerun passes`;
    logEvent(incident, "ci_failed", `${repo.repo} #${repo.pr.number}: ${checks.failing} failed; not merged`, now);
    out.push({ to: incident.lead, reason: "lead-update", text: `${repo.repo} #${repo.pr.number} CI failed (${checks.failing}). Not merged; still NOT fixed.` });
    return `Not merged: CI failed on ${repo.repo} #${repo.pr.number} (${checks.failing}). It stays marked not fixed, and merges automatically if a CI rerun passes. ${repo.pr.url}`;
  }
  if (!repo.pr.headSha) return `${repo.repo} #${repo.pr.number} has no checked commit yet.`;
  try {
    await gh().merge(repo.repo, repo.pr.number, repo.pr.headSha);
  } catch (error) {
    const live = await gh().pr(repo.repo, repo.pr.number).catch(() => undefined);
    if (live && live.headSha !== repo.pr.headSha) {
      repo.pr.headSha = live.headSha;
      repo.pr.ci = "pending";
      logEvent(incident, "pr_updated", `${repo.repo} #${repo.pr.number} changed after checks; re-checking before merge`, now);
      return `${repo.repo} #${repo.pr.number} changed after its checks ran. It merges once the new commit's CI passes.`;
    }
    const why = String(error instanceof Error ? error.message : error).slice(0, 200);
    repo.status = "needs_human";
    repo.note = `merge failed: ${why}`;
    a.status = "failed";
    a.result = `merge failed: ${why}`;
    logEvent(incident, "error", `${repo.repo} #${repo.pr.number}: merge failed: ${why}`, now);
    out.push({ to: incident.lead, reason: "lead-update", text: `${repo.repo} #${repo.pr.number} could not be merged (${why}). Marked needs human.` });
    return `Couldn't merge ${repo.repo} #${repo.pr.number}: ${why}. The lead is notified; it stays NOT fixed. ${repo.pr.url}`;
  }
  repo.status = "merged";
  a.status = "executed";
  a.result = "merged";
  logEvent(incident, "merged", `${repo.repo} #${repo.pr.number} merged after ${a.approvedBy?.name} approved`, now);
  out.push({ to: incident.lead, reason: "lead-update", text: `${a.approvedBy?.name} approved. ${repo.repo} #${repo.pr.number} merged.` });
  return `Merged ${repo.repo} #${repo.pr.number}. Thanks.`;
}

function leadCommand(incident: Incident, text: string, now: Date): { reply: string; out: Outbox[] } | undefined {
  const r = parseReply(text);
  if (r.action === "status") return { reply: summary(incident), out: [] };
  if (r.action === "skip") {
    const repo = incident.repos[r.repo];
    if (!repo) return { reply: `No repo named ${r.repo} in this incident. Repos: ${Object.keys(incident.repos).join(", ")}.`, out: [] };
    if (repo.status === "skipped") return { reply: `${r.repo} is already skipped.`, out: [] };
    if (repo.status === "merged") return { reply: `${r.repo} is already fixed (#${repo.pr?.number} merged); nothing to skip.`, out: [] };
    if (repo.status === "clean") return { reply: `${r.repo} is clean; nothing to skip.`, out: [] };
    repo.status = "skipped";
    repo.note = "skipped by lead";
    incident.skippedRepos.push(r.repo);
    const out: Outbox[] = [];
    for (const a of Object.values(incident.approvals)) {
      if (a.kind === "merge" && a.target === r.repo && open(a)) {
        a.status = "cancelled";
        a.result = "skipped by lead";
        out.push({ to: a.owner, reason: "skip", text: `Lead skipped ${r.repo} for ${incident.id}. No action needed on #${a.ref}; the PR stays open.` });
      }
    }
    logEvent(incident, "skip", `${r.repo} skipped by lead`, now);
    return { reply: `Skipped ${r.repo}. It stays listed as affected in the summary.`, out };
  }
  if (r.action === "close") {
    incident.status = "closed";
    incident.closedAt = now.toISOString();
    logEvent(incident, "closed", "closed by lead", now);
    return { reply: `CLOSED.\n${summary(incident)}`, out: [] };
  }
  return undefined;
}

/** Every inbound text goes through here. The sender is the channel principal, never the message body. */
export async function handleMessage(principal: string, text: string, now = new Date()): Promise<Result> {
  const owners = loadOwners();
  const phone = senderPhone(principal);
  const result = await updateIncident(async (incident) => {
    if (!incident || incident.status !== "open") return { reply: "No open incident. The lead can start one by naming the compromised package.", out: [] as Outbox[] };
    hydrate(incident);
    if (!phone) return { reply: "I can't verify who you are on this channel, so I can't take approvals here.", out: [] };
    const isLead = phone === incident.lead.phone || phone === owners.lead.phone;
    if (isLead) {
      const cmd = leadCommand(incident, text, now);
      if (cmd) return cmd;
    }
    const reply = parseReply(text);
    const sender = personByPhone(owners, phone);
    const res = resolveApproval(incident, phone, reply, sender, now);
    if (res.outcome === "wrong_sender") {
      logEvent(incident, "rejected", `${sender?.name ?? "an unlisted number"} tried to approve #${res.approval.ref} (${res.approval.target}); not an owner`, now);
      return { reply: res.message, out: [] };
    }
    if (res.outcome === "accepted") {
      logEvent(incident, "approved", `${sender?.name ?? "an unlisted number"} approved ${res.approval.kind} #${res.approval.ref} (${res.approval.target})`, now);
      return executeApproval(incident, res.approval, now);
    }
    if (res.outcome === "refused") {
      logEvent(incident, "held", `${sender?.name ?? "an unlisted number"} held #${res.approval.ref} (${res.approval.target})`, now);
      return { reply: `Holding #${res.approval.ref}. Lead notified.`, out: [{ to: incident.lead, reason: "lead-update", text: `${sender?.name ?? "an unlisted number"} is holding #${res.approval.ref} (${res.approval.target}).` }] };
    }
    if (isLead && res.outcome !== "already_done") {
      return { reply: "Lead commands: STATUS, SKIP <repo>, CLOSE. Owners approve their own items.", out: [] };
    }
    return { reply: res.message, out: [] };
  });
  return { reply: result.reply, sent: await sendAll(result.out, loadOwners().lead) };
}

/** Polls CI, Devin and approval deadlines. Safe to call often. */
export async function tick(now = new Date()): Promise<{ sent: Delivery[]; changes: string[] }> {
  const owners = loadOwners();
  const result = await updateIncident(async (incident) => {
    const out: Outbox[] = [];
    const changes: string[] = [];
    if (!incident || incident.status !== "open") return { out, changes };
    hydrate(incident);

    for (const repo of Object.values(incident.repos)) {
      if (repo.status === "skipped") continue;
      try {
        await tickRepo(incident, repo, owners, now, out, changes);
      } catch (error) {
        const why = String(error instanceof Error ? error.message : error).slice(0, 200);
        logEvent(incident, "error", `${repo.repo}: check failed, retrying next tick: ${why}`, now);
        changes.push(`${repo.repo}: check failed`);
      }
    }

    const escalations = escalateOverdue(incident, incident.lead.name, now);
    for (const e of escalations) if (e.reason.startsWith("escalation:") || e.reason === "lead-reping") logEvent(incident, "escalated", e.text, now);
    out.push(...escalations);
    const n = escalations.filter((e) => e.reason.startsWith("escalation:")).length;
    if (n) changes.push(`${n} escalation(s)`);
    if (escalations.some((e) => e.reason === "lead-reping")) changes.push("lead re-pinged");
    return { out, changes };
  });
  return { sent: await sendAll(result.out, owners.lead), changes: result.changes };
}

async function tickRepo(incident: Incident, repo: RepoState, owners: ReturnType<typeof loadOwners>, now: Date, out: Outbox[], changes: string[]) {
  {
    {
      if (repo.devin && repo.status === "fix_in_progress") {
        const cfg = owners.repos[repo.repo];
        const pastDeadline = Date.parse(repo.devin.deadline) <= now.getTime();
        let s: { status: string; pullRequests: string[] };
        try {
          s = await devin().get(repo.devin.sessionId);
        } catch (error) {
          if (!pastDeadline) {
            repo.note = `Devin API error, retrying: ${String(error).slice(0, 120)}`;
            return;
          }
          s = { status: "error", pullRequests: [] };
        }
        repo.devin.status = s.status;
        const prNumber = s.pullRequests.map((u) => Number(u.match(/\/pull\/(\d+)/)?.[1])).find((x) => x > 0);
        if (prNumber) {
          const number = prNumber;
          const pr = await gh().pr(repo.repo, number);
          repo.pr = { number, url: pr.url, branch: pr.branch, headSha: pr.headSha, ci: "pending", source: "devin" };
          repo.status = "awaiting_approval";
          const a = request(incident, "merge", repo.repo, cfg.owner, cfg.backup ?? owners.backup, now, number);
          out.push({ to: cfg.owner, reason: "owner-request", text: `Blast Radius ${incident.id}: Devin finished the ${repo.repo} fix (code change + upgrade). ${approvalLine(a, incident)}` });
          logEvent(incident, "pr", `${repo.repo}: Devin opened ${pr.url}`, now);
          changes.push(`${repo.repo}: Devin PR #${number}`);
        } else if (TERMINAL.has(s.status) || pastDeadline) {
          const why = TERMINAL.has(s.status) ? `Devin session ${s.status}` : "Devin is too slow";
          const files = { packageJson: (await gh().getFile(repo.repo, "package.json"))?.content ?? null, lockfile: (await gh().getFile(repo.repo, "package-lock.json"))?.content ?? null };
          try {
            repo.pr = await openPinPr(incident, repo.repo, files);
            const a = request(incident, "merge", repo.repo, cfg.owner, cfg.backup ?? owners.backup, now, repo.pr.number);
            out.push({ to: cfg.owner, reason: "owner-request", text: `Blast Radius ${incident.id}: ${why}; opened a pin-only PR for ${repo.repo}. It may need a code change. ${approvalLine(a, incident)}` });
          } catch (error) {
            repo.note = String(error).slice(0, 200);
          }
          repo.status = "needs_human";
          repo.note = `${why}; fallback pin PR${repo.pr ? ` #${repo.pr.number}` : " failed"}`;
          logEvent(incident, "fallback", `${repo.repo}: ${repo.note}`, now);
          out.push({ to: incident.lead, reason: "lead-update", text: `${repo.repo}: ${why}. Fell back to pin PR; marked needs human.` });
          changes.push(`${repo.repo}: fallback`);
        }
      }

      const prNumber = repo.pr?.number;
      const a = Object.values(incident.approvals).find((x) => x.kind === "merge" && x.target === repo.repo && x.prNumber === prNumber);
      // Poll pending CI, failed CI (a rerun may pass) and approved-but-unmerged PRs (a merge attempt may have errored).
      if (repo.pr && repo.status !== "merged" && (repo.pr.ci !== "success" || a?.status === "approved")) {
        const checks = await gh().checks(repo.repo, repo.pr.headSha ?? "");
        if (checks.state === "pending") return;
        const previous = repo.pr.ci;
        repo.pr.ci = checks.state;
        if (checks.state === "failure") {
          if (previous === "failure") return;
          repo.pr.failingCheck = checks.failing;
          if (repo.status !== "needs_human") repo.status = "ci_failed";
          const owner = owners.repos[repo.repo].owner;
          if (a?.status === "approved") a.result = `CI failed (${checks.failing}); merges if a rerun passes`;
          out.push({ to: owner, reason: "ci-failed", text: `${repo.repo} #${repo.pr.number}: CI failed (${checks.failing}). Not merging; it stays NOT fixed. ${repo.pr.url}` });
          logEvent(incident, "ci_failed", `${repo.repo} #${repo.pr.number}: ${checks.failing} failed`, now);
          changes.push(`${repo.repo}: CI failed`);
        } else if (a?.status === "approved") {
          await tryMerge(incident, repo, a, now, out);
          if ((repo.status as string) === "merged") changes.push(`${repo.repo}: merged`);
        } else if (previous === "failure" && a && open(a)) {
          if (repo.status === "ci_failed") repo.status = "awaiting_approval";
          logEvent(incident, "pr", `${repo.repo} #${repo.pr.number}: CI passed on rerun`, now);
          out.push({ to: owners.repos[repo.repo].owner, reason: "owner-request", text: `${repo.repo} #${repo.pr.number}: CI now passes. ${approvalLine(a, incident)}` });
          changes.push(`${repo.repo}: CI passed on rerun`);
        }
      }
    }
  }
}

export function summary(incident: Incident): string {
  const lines = [`${incident.id} ${incident.status.toUpperCase()}: ${incident.advisory.package}@${incident.advisory.badVersions.join(", ")}`];
  const label: Record<string, string> = {
    merged: "fixed (merged)",
    awaiting_approval: "PR waiting on owner",
    fix_in_progress: "Devin working",
    ci_failed: "NOT fixed (CI failed)",
    needs_human: "needs human",
    skipped: "skipped by lead (still affected)",
    affected: "affected, no fix",
    clean: "clean",
  };
  for (const r of Object.values(incident.repos)) {
    const held = Object.values(incident.approvals).find((a) => a.kind === "merge" && a.target === r.repo && a.status === "held" && a.prNumber === r.pr?.number);
    lines.push(`- ${r.repo}: ${held ? `held (${held.result})` : label[r.status]}${r.pr ? ` #${r.pr.number}` : ""}${r.note && r.status !== "skipped" ? ` (${r.note})` : ""}`);
  }
  for (const s of Object.values(incident.secrets)) lines.push(`- ${s.name}: ${s.status === "rotated" ? "rotated" : s.status.replace("_", " ")}`);
  const pending = Object.values(incident.approvals).filter(open);
  if (pending.length) lines.push(`Waiting on: ${pending.map((a) => `${a.escalatedAt && a.backup ? `${a.owner.name}/${a.backup.name}` : a.owner.name} #${a.ref}`).join(", ")}`);
  const mins = Math.max(1, Math.round(((incident.closedAt ? Date.parse(incident.closedAt) : Date.now()) - Date.parse(incident.openedAt)) / 60000));
  lines.push(`Elapsed: ${mins} min.`);
  return lines.join("\n");
}

export async function status(): Promise<string> {
  await tick();
  const incident = await readIncident();
  return incident ? summary(incident) : "No incident on record.";
}

export async function nextTargets() {
  const incident = await readIncident();
  if (!incident?.scope) return { reply: "No incident scanned yet." };
  return assessRisk(incident.scope, await loadRepos());
}

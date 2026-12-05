export type Iso = string;

export interface Advisory {
  id: string;
  ecosystem: "npm";
  package: string;
  badVersions: string[];
  /** Version ranges (e.g. ">= 1.0.0, < 1.2.3") also treated as bad; set for GitHub advisories. */
  badRanges?: string[];
  safeVersion: string;
  windowStart: Iso;
  windowEnd: Iso;
  summary: string;
  source: "fixture" | "osv" | "github";
  references?: string[];
}

export interface Occurrence {
  repo: string;
  lockfile: string;
  name: string;
  version: string;
  direct: boolean;
  path: string;
}

export interface CiBuild {
  repo: string;
  id: string;
  workflow: string;
  startedAt: Iso;
  url?: string;
  log: string | null;
  secrets: string[];
}

export type BuildVerdict = "ran_bad_version" | "clean" | "unverifiable";

export interface BuildFinding {
  repo: string;
  buildId: string;
  startedAt: Iso;
  verdict: BuildVerdict;
  reason: string;
  secrets: string[];
}

export type FixStrategy = "pin" | "devin" | "none";

export interface RepoFinding {
  repo: string;
  owner: string;
  affected: boolean;
  versions: string[];
  direct: boolean;
  fixStrategy: FixStrategy;
  builds: BuildFinding[];
  exposedSecrets: string[];
}

export interface ScopeReport {
  advisoryId: string;
  package: string;
  scannedAt: Iso;
  scannedRepos: string[];
  affectedRepos: string[];
  compromisedBuilds: BuildFinding[];
  exposedSecrets: string[];
  findings: RepoFinding[];
}

export type RepoStatus =
  | "clean"
  | "affected"
  | "fix_in_progress"
  | "awaiting_approval"
  | "merged"
  | "ci_failed"
  | "needs_human"
  | "skipped";

export interface PullRequestRef {
  number: number;
  url: string;
  branch: string;
  headSha?: string;
  ci: "pending" | "success" | "failure" | "unknown";
  failingCheck?: string;
  source: "pin" | "devin";
}

export interface DevinRun {
  sessionId: string;
  url: string;
  status: string;
  startedAt: Iso;
  deadline: Iso;
}

export interface RepoState {
  repo: string;
  owner: string;
  status: RepoStatus;
  fixStrategy: FixStrategy;
  pr?: PullRequestRef;
  devin?: DevinRun;
  note?: string;
}

export type SecretStatus = "exposed" | "awaiting_approval" | "rotated";

export interface SecretState {
  name: string;
  owner: string;
  repos: string[];
  status: SecretStatus;
  rotatedAt?: Iso;
}

export type ApprovalKind = "merge" | "rotate";
/** held: the owner replied NO but can still approve; cancelled: no longer needed (skipped, CI failed). */
export type ApprovalStatus = "pending" | "held" | "approved" | "executed" | "failed" | "cancelled";

export interface Person {
  name: string;
  phone: string;
}

export interface ApprovalRequest {
  ref: number;
  kind: ApprovalKind;
  target: string;
  /** For merges: the PR this approval is bound to. */
  prNumber?: number;
  owner: Person;
  backup?: Person;
  approvers: string[];
  requestedAt: Iso;
  deadline: Iso;
  escalatedAt?: Iso;
  leadPingedAt?: Iso;
  status: ApprovalStatus;
  approvedBy?: Person;
  approvedAt?: Iso;
  result?: string;
}

export interface IncidentEvent {
  at: Iso;
  kind: string;
  text: string;
}

export interface Incident {
  id: string;
  status: "open" | "closed";
  openedAt: Iso;
  closedAt?: Iso;
  lead: Person;
  leadConversation?: string;
  advisory: Advisory;
  scope?: ScopeReport;
  skippedRepos: string[];
  repos: Record<string, RepoState>;
  secrets: Record<string, SecretState>;
  approvals: Record<string, ApprovalRequest>;
  /** Next approval reference (OK <n> / ROTATE <n>), unique within the incident. */
  nextRef: number;
  events: IncidentEvent[];
}

export interface Outbox {
  to: Person;
  text: string;
  reason: string;
}

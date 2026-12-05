import { config } from "../../shared/config";

export interface DevinSession {
  sessionId: string;
  url: string;
  status: string;
  pullRequests: string[];
}

export interface Devin {
  readonly dryRun: boolean;
  create(input: { prompt: string; title: string; repo: string }): Promise<DevinSession>;
  get(sessionId: string): Promise<DevinSession>;
}

export const TERMINAL = new Set(["exit", "error", "suspended"]);

/** Devin API v3: https://docs.devin.ai/api-reference/v3/sessions/post-organizations-sessions */
export class DevinApi implements Devin {
  readonly dryRun = false;
  constructor(readonly apiKey: string, readonly orgId: string, readonly base = "https://api.devin.ai") {}

  private async call(method: string, path: string, body?: unknown) {
    const res = await fetch(`${this.base}/v3/organizations/${this.orgId}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Devin ${method} ${path} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return (await res.json()) as Record<string, any>;
  }

  private map(r: Record<string, any>): DevinSession {
    const prs = (r.pull_requests ?? []) as Array<{ pr_url?: string; url?: string } | string>;
    return {
      sessionId: r.session_id,
      url: r.url,
      status: r.status,
      pullRequests: prs.map((p) => (typeof p === "string" ? p : p.pr_url ?? p.url ?? "")).filter(Boolean),
    };
  }

  async create({ prompt, title }: { prompt: string; title: string }) {
    return this.map(await this.call("POST", "/sessions", { prompt, title, tags: ["blast-radius"] }));
  }

  async get(sessionId: string) {
    return this.map(await this.call("GET", `/sessions/${sessionId}`));
  }
}

/** Local stand-in. BLAST_DRY_DEVIN=fail|slow exercises the fallback path. */
export class DryRunDevin implements Devin {
  readonly dryRun = true;
  private started = new Map<string, number>();
  constructor(
    readonly mode = process.env.BLAST_DRY_DEVIN || "ok",
    readonly delayMs = Number(process.env.BLAST_DRY_DEVIN_DELAY_MS || 20_000),
    readonly onDone?: (repo: string) => string,
  ) {}
  async create({ repo }: { repo: string }) {
    const sessionId = `dry-devin-${repo}`;
    this.started.set(sessionId, Date.now());
    return { sessionId, url: `https://app.devin.ai/sessions/${sessionId}`, status: "running", pullRequests: [] };
  }
  async get(sessionId: string) {
    const started = this.started.get(sessionId) ?? Date.now();
    const done = Date.now() - started >= this.delayMs;
    const base = { sessionId, url: `https://app.devin.ai/sessions/${sessionId}`, pullRequests: [] as string[] };
    if (this.mode === "slow" || !done) return { ...base, status: "running" };
    if (this.mode === "fail") return { ...base, status: "error" };
    const repo = sessionId.replace("dry-devin-", "");
    return { ...base, status: "exit", pullRequests: this.onDone ? [this.onDone(repo)] : [] };
  }
  rememberStart(sessionId: string, startedAt: string) {
    if (!this.started.has(sessionId)) this.started.set(sessionId, Date.parse(startedAt));
  }
}

let instance: Devin | undefined;
export function devin(onDone?: (repo: string) => string): Devin {
  if (instance) return instance;
  const c = config();
  if (!c.dryRun && c.devinApiKey && c.devinOrgId) return (instance = new DevinApi(c.devinApiKey, c.devinOrgId));
  return (instance = new DryRunDevin(undefined, undefined, onDone));
}
export function setDevin(d: Devin | undefined) {
  instance = d;
}

export function devinPrompt(org: string, repo: string, pkg: string, safeVersion: string, bad: string[]) {
  return [
    `Security incident fix in https://github.com/${org}/${repo}.`,
    `${pkg}@${bad.join(", ")} is compromised. Upgrade to ${pkg}@${safeVersion} exactly in package.json and package-lock.json.`,
    `${safeVersion} removed formatLegacy(date, pattern); replace every call with format(date, pattern) and convert the pattern to date-fns tokens (MM/DD/YYYY hh:mm -> MM/dd/yyyy hh:mm).`,
    "Run `node ci/check.mjs` until it passes, then open one PR against main titled",
    `"fix: upgrade ${pkg} to ${safeVersion} (incident)". Do not merge it.`,
  ].join("\n");
}

import { config } from "../../shared/config";

export interface CheckSummary {
  state: "pending" | "success" | "failure";
  failing?: string;
}

export interface CreatedPr {
  number: number;
  url: string;
  branch: string;
  headSha: string;
}

export interface GitHub {
  readonly dryRun: boolean;
  getFile(repo: string, path: string, ref?: string): Promise<{ content: string; sha: string } | null>;
  openPr(input: { repo: string; branch: string; title: string; body: string; files: Record<string, string>; message: string }): Promise<CreatedPr>;
  checks(repo: string, sha: string): Promise<CheckSummary>;
  pr(repo: string, number: number): Promise<{ number: number; url: string; branch: string; headSha: string; merged: boolean }>;
  /** Merges only if the PR head is still `sha` (the commit whose checks passed). */
  merge(repo: string, number: number, sha: string): Promise<void>;
  comment(repo: string, number: number, body: string): Promise<void>;
}

export class GitHubApi implements GitHub {
  readonly dryRun = false;
  constructor(readonly token: string, readonly org: string, readonly api = "https://api.github.com") {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.api}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`GitHub ${method} ${path} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  async getFile(repo: string, path: string, ref?: string) {
    try {
      const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
      const r = await this.call<{ content: string; sha: string }>("GET", `/repos/${this.org}/${repo}/contents/${path}${q}`);
      return { content: Buffer.from(r.content, "base64").toString("utf8"), sha: r.sha };
    } catch (error) {
      if (String(error).includes("-> 404")) return null;
      throw error;
    }
  }

  async openPr({ repo, branch, title, body, files, message }: Parameters<GitHub["openPr"]>[0]) {
    const base = await this.call<{ default_branch: string }>("GET", `/repos/${this.org}/${repo}`);
    const head = await this.call<{ object: { sha: string } }>("GET", `/repos/${this.org}/${repo}/git/ref/heads/${base.default_branch}`);
    try {
      await this.call("POST", `/repos/${this.org}/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: head.object.sha });
    } catch (error) {
      if (!String(error).includes("-> 422")) throw error;
    }
    for (const [path, content] of Object.entries(files)) {
      const existing = await this.getFile(repo, path, branch);
      await this.call("PUT", `/repos/${this.org}/${repo}/contents/${path}`, {
        message,
        content: Buffer.from(content).toString("base64"),
        branch,
        ...(existing ? { sha: existing.sha } : {}),
      });
    }
    const open = await this.call<Array<{ number: number; html_url: string; head: { sha: string } }>>(
      "GET",
      `/repos/${this.org}/${repo}/pulls?state=open&head=${this.org}:${branch}`,
    );
    const pr =
      open[0] ??
      (await this.call<{ number: number; html_url: string; head: { sha: string } }>("POST", `/repos/${this.org}/${repo}/pulls`, {
        title,
        body,
        head: branch,
        base: base.default_branch,
      }));
    return { number: pr.number, url: pr.html_url, branch, headSha: pr.head.sha };
  }

  async checks(repo: string, sha: string): Promise<CheckSummary> {
    const r = await this.call<{ check_runs: Array<{ name: string; status: string; conclusion: string | null }> }>(
      "GET",
      `/repos/${this.org}/${repo}/commits/${sha}/check-runs`,
    );
    if (!r.check_runs.length) return { state: "pending" };
    const failing = r.check_runs.find((c) => c.status === "completed" && !["success", "neutral", "skipped"].includes(c.conclusion ?? ""));
    if (failing) return { state: "failure", failing: failing.name };
    return r.check_runs.every((c) => c.status === "completed") ? { state: "success" } : { state: "pending" };
  }

  async pr(repo: string, number: number) {
    const r = await this.call<{ number: number; html_url: string; head: { ref: string; sha: string }; merged: boolean }>(
      "GET",
      `/repos/${this.org}/${repo}/pulls/${number}`,
    );
    return { number: r.number, url: r.html_url, branch: r.head.ref, headSha: r.head.sha, merged: r.merged };
  }

  async merge(repo: string, number: number, sha: string) {
    await this.call("PUT", `/repos/${this.org}/${repo}/pulls/${number}/merge`, { merge_method: "squash", sha });
  }

  async comment(repo: string, number: number, body: string) {
    await this.call("POST", `/repos/${this.org}/${repo}/issues/${number}/comments`, { body });
  }
}

/** Simulates GitHub for local runs. CI is decided by the same rules as demo/template/check.mjs. */
export class DryRunGitHub implements GitHub {
  readonly dryRun = true;
  private next = 12;
  private prs = new Map<string, { number: number; branch: string; headSha: string; merged: boolean }>();
  constructor(readonly org: string, readonly read: (repo: string, path: string) => string | null) {}

  async getFile(repo: string, path: string) {
    const content = this.read(repo, path);
    return content == null ? null : { content, sha: "dry" };
  }

  async openPr({ repo, branch, files }: Parameters<GitHub["openPr"]>[0]) {
    const key = `${repo}#${branch}`;
    const existing = this.prs.get(key);
    const number = existing?.number ?? this.next++;
    const src = files["src/index.js"] ?? this.read(repo, "src/index.js") ?? "";
    const lock = files["package-lock.json"] ?? this.read(repo, "package-lock.json") ?? "";
    const pass = !lock.includes('"version": "1.4.1"') && !src.includes("formatLegacy(");
    const pr = { number, branch, headSha: `dry-${pass ? "pass" : "fail"}-${number}`, merged: false };
    this.prs.set(key, pr);
    return { number, url: `https://github.com/${this.org}/${repo}/pull/${number}`, branch, headSha: pr.headSha };
  }

  async checks(_repo: string, sha: string): Promise<CheckSummary> {
    if (sha.startsWith("dry-pass")) return { state: "success" };
    if (sha.startsWith("dry-fail")) return { state: "failure", failing: "ci / check" };
    return { state: "pending" };
  }

  async pr(repo: string, number: number) {
    const found = [...this.prs.entries()].find(([k, v]) => k.startsWith(`${repo}#`) && v.number === number)?.[1];
    if (!found) throw new Error(`dry-run: no PR ${repo}#${number}`);
    return { ...found, url: `https://github.com/${this.org}/${repo}/pull/${number}` };
  }

  async merge(repo: string, number: number, sha: string) {
    const found = [...this.prs.values()].find((v) => v.number === number);
    if (found && found.headSha !== sha) throw new Error(`head changed from ${sha} to ${found.headSha}`);
    if (found) found.merged = true;
    void repo;
  }

  async comment() {}

  /** Lets a dry-run Devin session "open" its PR. */
  registerPr(repo: string, branch: string, pass: boolean): CreatedPr {
    const number = this.next++;
    const headSha = `dry-${pass ? "pass" : "fail"}-${number}`;
    this.prs.set(`${repo}#${branch}`, { number, branch, headSha, merged: false });
    return { number, url: `https://github.com/${this.org}/${repo}/pull/${number}`, branch, headSha };
  }

  hydrate(prs: Array<{ repo: string; number: number; branch: string; headSha: string }>) {
    for (const p of prs) {
      this.prs.set(`${p.repo}#${p.branch}`, { number: p.number, branch: p.branch, headSha: p.headSha, merged: false });
      this.next = Math.max(this.next, p.number + 1);
    }
  }
}

let instance: GitHub | undefined;
export function github(read?: (repo: string, path: string) => string | null): GitHub {
  if (instance) return instance;
  const c = config();
  if (!c.dryRun && c.githubToken) return (instance = new GitHubApi(c.githubToken, c.githubOrg));
  if (!read) throw new Error("dry-run GitHub needs a local file reader");
  return (instance = new DryRunGitHub(c.githubOrg, read));
}
export function setGitHub(gh: GitHub | undefined) {
  instance = gh;
}

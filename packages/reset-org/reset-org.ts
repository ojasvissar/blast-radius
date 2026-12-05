import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { readdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type SodiumType from "libsodium-wrappers";

const require = createRequire(import.meta.url);
const sodium: typeof SodiumType = require("libsodium-wrappers");

export const DEFAULT_ORG = "blast-radius-demo";
export const DEFAULT_REPOS = [
  "payments-api",
  "legacy-billing",
  "invoice-worker",
  "customer-portal",
  "reporting-api",
] as const;
export const DEFAULT_SECRET_NAME = "NPM_TOKEN";
export const DEFAULT_SECRET_REPOS = ["payments-api", "invoice-worker"] as const;
export const DEFAULT_SECRET_VALUE = "br-demo-dummy-npm-token-unrotated";
export const DEFAULT_BASELINE_TAG = "demo-baseline";
export const DEFAULT_STATE_CANDIDATES = [
  ".blast-radius/state.json",
  "state/incident-state.json",
  "data/incident-state.json",
] as const;

const IGNORED_SEED_ENTRIES = new Set([".git", "node_modules"]);
const GITHUB_API_BASE = "https://api.github.com";

export interface ResetConfig {
  org: string;
  repos: string[];
  baselineTag: string;
  demoDir: string;
  seed: boolean;
  secretName: string;
  secretRepos: string[];
  secretValue: string;
  stateFiles: string[];
  explicitStateFiles: boolean;
  stateResetUrl: string | null;
  stateResetToken: string | null;
  githubToken: string | null;
  apiBaseUrl: string;
  dryRun: boolean;
  skipRepos: boolean;
  skipSecrets: boolean;
  skipState: boolean;
  help: boolean;
}

export interface RepoFile {
  path: string;
  mode: "100644" | "100755";
  contentBase64: string;
}

export interface RepoResetResult {
  repo: string;
  defaultBranch: string;
  closedPrs: number;
  deletedBranches: string[];
  baselineAction: "seeded" | "reset" | "already-clean" | "dry-run" | "skipped";
  baselineSha: string | null;
  error?: string;
}

export interface SecretResetResult {
  repo: string;
  secretName: string;
  status: "reset" | "dry-run" | "skipped";
  error?: string;
}

export interface StateResetResult {
  removedFiles: string[];
  absentFiles: string[];
  remoteStatus: "reset" | "dry-run" | "skipped";
  error?: string;
}

export interface ResetSummary {
  org: string;
  dryRun: boolean;
  repos: RepoResetResult[];
  secrets: SecretResetResult[];
  state: StateResetResult;
  ok: boolean;
}

export interface ResetDependencies {
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  seal?: (plaintext: string, publicKeyBase64: string) => Promise<string>;
}

interface GitHubRepoInfo {
  default_branch: string;
}

interface GitHubPullRequest {
  number: number;
  title: string;
}

interface GitHubBranch {
  name: string;
}

interface GitHubRef {
  ref: string;
  object: {
    sha: string;
    type: string;
  };
}

interface GitHubTagObject {
  object: {
    sha: string;
    type: string;
  };
}

interface GitHubPublicKey {
  key_id: string;
  key: string;
}

export class GitHubApiError extends Error {
  readonly status: number;
  readonly method: string;
  readonly path: string;

  constructor(method: string, path: string, status: number, message: string) {
    super(`GitHub API ${method} ${path} failed (${status}): ${message}`);
    this.name = "GitHubApiError";
    this.status = status;
    this.method = method;
    this.path = path;
  }
}

export function getRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../..");
}

function splitCsv(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function encodeRefName(refName: string): string {
  return refName
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function parseArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
  repoRoot: string = getRepoRoot(),
): ResetConfig {
  let org = env.GITHUB_ORG?.trim() || DEFAULT_ORG;
  let repos: string[] = env.DEMO_REPOS ? splitCsv(env.DEMO_REPOS) : [...DEFAULT_REPOS];
  let explicitRepos = Boolean(env.DEMO_REPOS);
  let baselineTag = env.DEMO_BASELINE_TAG?.trim() || DEFAULT_BASELINE_TAG;
  let demoDir = env.DEMO_DIR
    ? path.resolve(repoRoot, env.DEMO_DIR)
    : path.join(repoRoot, "demo", "repos");
  let seed = false;
  let secretName = env.DEMO_SECRET_NAME?.trim() || DEFAULT_SECRET_NAME;
  let secretRepos: string[] = env.DEMO_SECRET_REPOS
    ? splitCsv(env.DEMO_SECRET_REPOS)
    : [...DEFAULT_SECRET_REPOS];
  let explicitSecretRepos = Boolean(env.DEMO_SECRET_REPOS);
  let secretValue = env.DEMO_SECRET_VALUE || DEFAULT_SECRET_VALUE;
  let stateFiles: string[] = env.STATE_FILE
    ? splitCsv(env.STATE_FILE).map((p) => path.resolve(repoRoot, p))
    : DEFAULT_STATE_CANDIDATES.map((p) => path.join(repoRoot, p));
  let explicitStateFiles = Boolean(env.STATE_FILE);
  let stateResetUrl = env.STATE_RESET_URL?.trim() || null;
  let stateResetToken = env.STATE_RESET_TOKEN?.trim() || null;
  const githubToken = env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim() || null;
  const apiBaseUrl = (env.GITHUB_API_URL?.trim() || GITHUB_API_BASE).replace(/\/+$/, "");
  let dryRun = false;
  let skipRepos = false;
  let skipSecrets = false;
  let skipState = false;
  let help = false;

  const takeValue = (index: number, flag: string): string => {
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--help":
      case "-h":
        help = true;
        break;
      case "--dry-run":
        dryRun = true;
        break;
      case "--seed":
        seed = true;
        break;
      case "--skip-repos":
        skipRepos = true;
        break;
      case "--skip-secrets":
        skipSecrets = true;
        break;
      case "--skip-state":
        skipState = true;
        break;
      case "--org":
        org = takeValue(i, arg);
        i += 1;
        break;
      case "--repos":
        repos = splitCsv(takeValue(i, arg));
        explicitRepos = true;
        i += 1;
        break;
      case "--baseline-tag":
        baselineTag = takeValue(i, arg);
        i += 1;
        break;
      case "--demo-dir":
        demoDir = path.resolve(repoRoot, takeValue(i, arg));
        i += 1;
        break;
      case "--secret-name":
        secretName = takeValue(i, arg);
        i += 1;
        break;
      case "--secret-repos":
        secretRepos = splitCsv(takeValue(i, arg));
        explicitSecretRepos = true;
        i += 1;
        break;
      case "--secret-value":
        secretValue = takeValue(i, arg);
        i += 1;
        break;
      case "--state-file":
        stateFiles = splitCsv(takeValue(i, arg)).map((p) => path.resolve(repoRoot, p));
        explicitStateFiles = true;
        i += 1;
        break;
      case "--state-reset-url":
        stateResetUrl = takeValue(i, arg);
        i += 1;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (explicitRepos && !explicitSecretRepos) {
    const repoSet = new Set(repos);
    secretRepos = secretRepos.filter((repo) => repoSet.has(repo));
  }

  return {
    org,
    repos,
    baselineTag,
    demoDir,
    seed,
    secretName,
    secretRepos,
    secretValue,
    stateFiles,
    explicitStateFiles,
    stateResetUrl,
    stateResetToken,
    githubToken,
    apiBaseUrl,
    dryRun,
    skipRepos,
    skipSecrets,
    skipState,
    help,
  };
}

export function formatHelp(): string {
  return `Usage: node scripts/reset-org.ts [options]

Restores the Blast Radius demo GitHub repos, dummy Actions secrets, and incident state in one command.

Options:
  --dry-run                Print planned actions without mutating GitHub or state
  --seed                   Rebuild baseline commit from demo/repos/<repo> and update the baseline tag
  --org <name>             GitHub org (default: ${DEFAULT_ORG}, env: GITHUB_ORG)
  --repos <a,b,...>        Comma-separated target repos (default: all 5 demo repos, env: DEMO_REPOS)
  --baseline-tag <tag>     Git tag used as clean baseline (default: ${DEFAULT_BASELINE_TAG}, env: DEMO_BASELINE_TAG)
  --demo-dir <path>        Local demo repos directory (default: demo/repos, env: DEMO_DIR)
  --secret-name <name>     Actions secret name to restore (default: ${DEFAULT_SECRET_NAME}, env: DEMO_SECRET_NAME)
  --secret-repos <a,b,...> Repos whose secret is restored (default: ${DEFAULT_SECRET_REPOS.join(",")}, env: DEMO_SECRET_REPOS)
  --secret-value <value>   Dummy secret value to restore (env: DEMO_SECRET_VALUE)
  --state-file <path,...>  Local incident state JSON file(s) to clear (env: STATE_FILE)
  --state-reset-url <url>  Optional HTTP endpoint to POST for remote state reset (env: STATE_RESET_URL)
  --skip-repos             Skip closing PRs, deleting branches, and resetting main
  --skip-secrets           Skip restoring GitHub Actions secrets
  --skip-state             Skip clearing local/remote incident state
  -h, --help               Show this help message

Environment:
  GITHUB_TOKEN / GH_TOKEN  Fine-grained token for ${DEFAULT_ORG} (contents, pull_requests, secrets)
  STATE_RESET_TOKEN        Optional Bearer token for STATE_RESET_URL
`;
}

export async function sealSecret(
  plaintext: string,
  publicKeyBase64: string,
): Promise<string> {
  await sodium.ready;
  const publicKeyBytes = sodium.from_base64(
    publicKeyBase64,
    sodium.base64_variants.ORIGINAL,
  );
  const messageBytes = sodium.from_string(plaintext);
  const encryptedBytes = sodium.crypto_box_seal(messageBytes, publicKeyBytes);
  return sodium.to_base64(encryptedBytes, sodium.base64_variants.ORIGINAL);
}

export async function collectRepoFiles(repoDir: string): Promise<RepoFile[]> {
  const files: RepoFile[] = [];

  async function walk(currentDir: string, relativePrefix: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (IGNORED_SEED_ENTRIES.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      const relPath = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        await walk(fullPath, relPath);
      } else if (entry.isFile()) {
        const [fileStat, content] = await Promise.all([stat(fullPath), readFile(fullPath)]);
        const mode: "100644" | "100755" = (fileStat.mode & 0o111) !== 0 ? "100755" : "100644";
        files.push({
          path: relPath,
          mode,
          contentBase64: content.toString("base64"),
        });
      }
    }
  }

  await walk(repoDir, "");
  if (files.length === 0) {
    throw new Error(`No files found in demo directory: ${repoDir}`);
  }
  return files;
}

function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) {
    return null;
  }
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match) {
      return match[1];
    }
  }
  return null;
}

export interface GitHubClient {
  request<T>(method: string, apiPath: string, body?: unknown): Promise<T>;
  requestOrNull<T>(method: string, apiPath: string, okMissingStatuses?: number[]): Promise<T | null>;
  paginate<T>(apiPath: string): Promise<T[]>;
}

export function createGitHubClient(
  token: string,
  apiBaseUrl: string = GITHUB_API_BASE,
  fetchImpl: typeof fetch = fetch,
): GitHubClient {
  const headersBase: Record<string, string> = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "blast-radius-demo-reset",
  };

  async function doFetch(
    method: string,
    urlOrPath: string,
    body?: unknown,
  ): Promise<{ response: Response; displayPath: string }> {
    const isAbsolute = urlOrPath.startsWith("http://") || urlOrPath.startsWith("https://");
    const url = isAbsolute ? urlOrPath : `${apiBaseUrl}${urlOrPath}`;
    const displayPath = isAbsolute ? urlOrPath.replace(apiBaseUrl, "") : urlOrPath;

    const headers: Record<string, string> = { ...headersBase };
    let payload: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }

    const response = await fetchImpl(url, {
      method,
      headers,
      body: payload,
    });
    return { response, displayPath };
  }

  async function readErrorMessage(response: Response): Promise<string> {
    const text = await response.text();
    if (!text) {
      return response.statusText || "Request failed";
    }
    try {
      const parsed = JSON.parse(text) as { message?: string };
      return parsed.message || text;
    } catch {
      return text;
    }
  }

  return {
    async request<T>(method: string, apiPath: string, body?: unknown): Promise<T> {
      const { response, displayPath } = await doFetch(method, apiPath, body);
      if (!response.ok) {
        const message = await readErrorMessage(response);
        throw new GitHubApiError(method, displayPath, response.status, message);
      }
      if (response.status === 204) {
        return undefined as T;
      }
      const text = await response.text();
      return (text ? JSON.parse(text) : undefined) as T;
    },

    async requestOrNull<T>(
      method: string,
      apiPath: string,
      okMissingStatuses: number[] = [404],
    ): Promise<T | null> {
      const { response, displayPath } = await doFetch(method, apiPath);
      if (okMissingStatuses.includes(response.status)) {
        return null;
      }
      if (!response.ok) {
        const message = await readErrorMessage(response);
        throw new GitHubApiError(method, displayPath, response.status, message);
      }
      const text = await response.text();
      return (text ? JSON.parse(text) : null) as T | null;
    },

    async paginate<T>(apiPath: string): Promise<T[]> {
      const results: T[] = [];
      let nextUrl: string | null = apiPath;
      while (nextUrl) {
        const { response, displayPath } = await doFetch("GET", nextUrl);
        if (!response.ok) {
          const message = await readErrorMessage(response);
          throw new GitHubApiError("GET", displayPath, response.status, message);
        }
        const page = (await response.json()) as T[];
        results.push(...page);
        nextUrl = parseNextLink(response.headers.get("link"));
      }
      return results;
    },
  };
}

async function resolveTagCommitSha(
  gh: GitHubClient,
  org: string,
  repo: string,
  tagRef: GitHubRef,
): Promise<string> {
  let currentSha = tagRef.object.sha;
  let currentType = tagRef.object.type;
  while (currentType === "tag") {
    const tagObj = await gh.request<GitHubTagObject>(
      "GET",
      `/repos/${org}/${repo}/git/tags/${currentSha}`,
    );
    currentSha = tagObj.object.sha;
    currentType = tagObj.object.type;
  }
  return currentSha;
}

async function seedRepoFromLocalDir(
  gh: GitHubClient,
  org: string,
  repo: string,
  defaultBranch: string,
  baselineTag: string,
  localRepoDir: string,
  hasDefaultBranchRef: boolean,
  hasBaselineTag: boolean,
): Promise<string> {
  const files = await collectRepoFiles(localRepoDir);

  if (!hasDefaultBranchRef) {
    // GitHub's Git Data API rejects blob/tree creation on a 0-commit repo.
    // Omit `branch` so GitHub initializes the repository's unborn default branch.
    await gh.request("PUT", `/repos/${org}/${repo}/contents/.gitkeep`, {
      message: "Initialize repository for demo baseline seed",
      content: Buffer.from("").toString("base64"),
    });
  }

  const treeEntries: Array<{
    path: string;
    mode: "100644" | "100755";
    type: "blob";
    sha: string;
  }> = [];

  for (const file of files) {
    const blob = await gh.request<{ sha: string }>(
      "POST",
      `/repos/${org}/${repo}/git/blobs`,
      {
        content: file.contentBase64,
        encoding: "base64",
      },
    );
    treeEntries.push({
      path: file.path,
      mode: file.mode,
      type: "blob",
      sha: blob.sha,
    });
  }

  const tree = await gh.request<{ sha: string }>(
    "POST",
    `/repos/${org}/${repo}/git/trees`,
    { tree: treeEntries },
  );

  const commit = await gh.request<{ sha: string }>(
    "POST",
    `/repos/${org}/${repo}/git/commits`,
    {
      message: `Reset demo baseline for ${repo}`,
      tree: tree.sha,
      parents: [],
    },
  );

  await gh.request(
    "PATCH",
    `/repos/${org}/${repo}/git/refs/heads/${encodeRefName(defaultBranch)}`,
    {
      sha: commit.sha,
      force: true,
    },
  );

  if (hasBaselineTag) {
    await gh.request(
      "PATCH",
      `/repos/${org}/${repo}/git/refs/tags/${encodeRefName(baselineTag)}`,
      {
        sha: commit.sha,
        force: true,
      },
    );
  } else {
    await gh.request("POST", `/repos/${org}/${repo}/git/refs`, {
      ref: `refs/tags/${baselineTag}`,
      sha: commit.sha,
    });
  }

  return commit.sha;
}

export async function resetRepo(
  gh: GitHubClient,
  config: ResetConfig,
  repo: string,
  log: (line: string) => void = console.log,
): Promise<RepoResetResult> {
  const repoInfo = await gh.request<GitHubRepoInfo>(
    "GET",
    `/repos/${config.org}/${repo}`,
  );
  const defaultBranch = repoInfo.default_branch || "main";

  // 1. Close all open pull requests.
  const openPrs = await gh.paginate<GitHubPullRequest>(
    `/repos/${config.org}/${repo}/pulls?state=open&per_page=100`,
  );
  for (const pr of openPrs) {
    if (config.dryRun) {
      log(`[dry-run] ${config.org}/${repo}: would close PR #${pr.number} (${pr.title})`);
    } else {
      await gh.request("PATCH", `/repos/${config.org}/${repo}/pulls/${pr.number}`, {
        state: "closed",
      });
    }
  }

  // 2. Restore default branch to clean baseline.
  const defaultBranchRef = await gh.requestOrNull<GitHubRef>(
    "GET",
    `/repos/${config.org}/${repo}/git/ref/heads/${encodeRefName(defaultBranch)}`,
    [404, 409],
  );
  const baselineTagRef = await gh.requestOrNull<GitHubRef>(
    "GET",
    `/repos/${config.org}/${repo}/git/ref/tags/${encodeRefName(config.baselineTag)}`,
    [404, 409],
  );

  const localRepoDir = path.join(config.demoDir, repo);
  let baselineAction: RepoResetResult["baselineAction"];
  let baselineSha: string | null = null;

  if (config.seed || !baselineTagRef) {
    if (!existsSync(localRepoDir)) {
      throw new Error(
        `No '${config.baselineTag}' tag on ${config.org}/${repo} and local demo dir not found at ${localRepoDir}. Run with --seed from a checkout containing demo/repos/.`,
      );
    }
    if (config.dryRun) {
      const files = await collectRepoFiles(localRepoDir);
      log(
        `[dry-run] ${config.org}/${repo}: would seed ${defaultBranch} and tag '${config.baselineTag}' from ${localRepoDir} (${files.length} files)`,
      );
      baselineAction = "dry-run";
    } else {
      baselineSha = await seedRepoFromLocalDir(
        gh,
        config.org,
        repo,
        defaultBranch,
        config.baselineTag,
        localRepoDir,
        Boolean(defaultBranchRef),
        Boolean(baselineTagRef),
      );
      baselineAction = "seeded";
    }
  } else {
    baselineSha = await resolveTagCommitSha(gh, config.org, repo, baselineTagRef);
    const currentHeadSha = defaultBranchRef?.object.sha ?? null;

    if (currentHeadSha === baselineSha) {
      baselineAction = "already-clean";
    } else if (config.dryRun) {
      log(
        `[dry-run] ${config.org}/${repo}: would reset ${defaultBranch} from ${currentHeadSha ?? "none"} to ${config.baselineTag} (${baselineSha.slice(0, 7)})`,
      );
      baselineAction = "dry-run";
    } else if (defaultBranchRef) {
      await gh.request(
        "PATCH",
        `/repos/${config.org}/${repo}/git/refs/heads/${encodeRefName(defaultBranch)}`,
        {
          sha: baselineSha,
          force: true,
        },
      );
      baselineAction = "reset";
    } else {
      await gh.request("POST", `/repos/${config.org}/${repo}/git/refs`, {
        ref: `refs/heads/${defaultBranch}`,
        sha: baselineSha,
      });
      baselineAction = "reset";
    }
  }

  // 3. Delete all non-default branches.
  const branches = await gh.paginate<GitHubBranch>(
    `/repos/${config.org}/${repo}/branches?per_page=100`,
  );
  const nonDefaultBranches = branches
    .map((branch) => branch.name)
    .filter((name) => name !== defaultBranch);

  const deletedBranches: string[] = [];
  for (const branchName of nonDefaultBranches) {
    if (config.dryRun) {
      log(`[dry-run] ${config.org}/${repo}: would delete branch '${branchName}'`);
      deletedBranches.push(branchName);
    } else {
      try {
        await gh.request(
          "DELETE",
          `/repos/${config.org}/${repo}/git/refs/heads/${encodeRefName(branchName)}`,
        );
        deletedBranches.push(branchName);
      } catch (err) {
        if (
          err instanceof GitHubApiError &&
          (err.status === 404 ||
            (err.status === 422 &&
              err.message.toLowerCase().includes("reference does not exist")))
        ) {
          // Branch was already deleted (e.g., auto-deleted when PR closed).
          continue;
        }
        throw err;
      }
    }
  }

  return {
    repo,
    defaultBranch,
    closedPrs: openPrs.length,
    deletedBranches,
    baselineAction,
    baselineSha,
  };
}

export async function resetRepoSecret(
  gh: GitHubClient,
  config: ResetConfig,
  repo: string,
  deps: { log?: (line: string) => void; seal?: (plaintext: string, publicKeyBase64: string) => Promise<string> } = {},
): Promise<SecretResetResult> {
  const log = deps.log ?? console.log;
  const seal = deps.seal ?? sealSecret;

  if (config.dryRun) {
    log(
      `[dry-run] ${config.org}/${repo}: would restore Actions secret '${config.secretName}'`,
    );
    return { repo, secretName: config.secretName, status: "dry-run" };
  }

  const publicKey = await gh.request<GitHubPublicKey>(
    "GET",
    `/repos/${config.org}/${repo}/actions/secrets/public-key`,
  );
  const encryptedValue = await seal(config.secretValue, publicKey.key);

  await gh.request(
    "PUT",
    `/repos/${config.org}/${repo}/actions/secrets/${encodeURIComponent(config.secretName)}`,
    {
      encrypted_value: encryptedValue,
      key_id: publicKey.key_id,
    },
  );

  return { repo, secretName: config.secretName, status: "reset" };
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}

export async function resetState(
  config: ResetConfig,
  deps: { fetchImpl?: typeof fetch; log?: (line: string) => void } = {},
): Promise<StateResetResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const log = deps.log ?? console.log;
  const removedFiles: string[] = [];
  const absentFiles: string[] = [];

  for (const filePath of config.stateFiles) {
    if (existsSync(filePath)) {
      if (config.dryRun) {
        log(`[dry-run] state: would remove ${filePath}`);
      } else {
        await unlink(filePath);
      }
      removedFiles.push(filePath);
    } else if (config.explicitStateFiles) {
      absentFiles.push(filePath);
    }
  }

  let remoteStatus: StateResetResult["remoteStatus"] = "skipped";
  if (config.stateResetUrl) {
    const parsedUrl = new URL(config.stateResetUrl);
    if (
      config.stateResetToken &&
      parsedUrl.protocol !== "https:" &&
      !isLoopbackHost(parsedUrl.hostname)
    ) {
      throw new Error(
        `Refusing to send STATE_RESET_TOKEN over unencrypted ${parsedUrl.protocol} URL (${config.stateResetUrl}); use https://.`,
      );
    }

    if (config.dryRun) {
      log(`[dry-run] state: would POST ${config.stateResetUrl}`);
      remoteStatus = "dry-run";
    } else {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (config.stateResetToken) {
        headers.Authorization = `Bearer ${config.stateResetToken}`;
      }
      const response = await fetchImpl(config.stateResetUrl, {
        method: "POST",
        headers,
        redirect: "manual",
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        throw new Error(
          `State reset endpoint ${config.stateResetUrl} redirected (${response.status}${location ? ` -> ${location}` : ""}); refusing to follow redirect`,
        );
      }
      if (!response.ok) {
        const body = await response.text();
        throw new Error(
          `State reset endpoint ${config.stateResetUrl} failed (${response.status}): ${body || response.statusText}`,
        );
      }
      remoteStatus = "reset";
    }
  }

  return { removedFiles, absentFiles, remoteStatus };
}

export async function resetDemo(
  config: ResetConfig,
  deps: ResetDependencies = {},
): Promise<ResetSummary> {
  const log = deps.log ?? console.log;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const needsGitHub = !config.skipRepos || !config.skipSecrets;

  if (needsGitHub && !config.githubToken && !config.dryRun) {
    throw new Error(
      "GITHUB_TOKEN (or GH_TOKEN) is required to reset GitHub repos and secrets. Set it in .env or the environment, or pass --dry-run.",
    );
  }

  const gh =
    needsGitHub && config.githubToken
      ? createGitHubClient(config.githubToken, config.apiBaseUrl, fetchImpl)
      : null;

  const repoResults: RepoResetResult[] = [];
  const secretResults: SecretResetResult[] = [];
  let hasError = false;

  if (!config.skipRepos) {
    for (const repo of config.repos) {
      if (!gh) {
        log(
          `[dry-run] ${config.org}/${repo}: would close open PRs, reset default branch to '${config.baselineTag}', and delete non-default branches (offline plan; set GITHUB_TOKEN to inspect live state)`,
        );
        repoResults.push({
          repo,
          defaultBranch: "main",
          closedPrs: 0,
          deletedBranches: [],
          baselineAction: "dry-run",
          baselineSha: null,
        });
        continue;
      }
      try {
        const result = await resetRepo(gh, config, repo, log);
        repoResults.push(result);
      } catch (err) {
        hasError = true;
        const message = err instanceof Error ? err.message : String(err);
        repoResults.push({
          repo,
          defaultBranch: "main",
          closedPrs: 0,
          deletedBranches: [],
          baselineAction: "skipped",
          baselineSha: null,
          error: message,
        });
      }
    }
  }

  if (!config.skipSecrets) {
    for (const repo of config.secretRepos) {
      if (!gh) {
        log(
          `[dry-run] ${config.org}/${repo}: would restore Actions secret '${config.secretName}'`,
        );
        secretResults.push({
          repo,
          secretName: config.secretName,
          status: "dry-run",
        });
        continue;
      }
      try {
        const result = await resetRepoSecret(gh, config, repo, {
          log,
          seal: deps.seal,
        });
        secretResults.push(result);
      } catch (err) {
        hasError = true;
        const message = err instanceof Error ? err.message : String(err);
        secretResults.push({
          repo,
          secretName: config.secretName,
          status: "skipped",
          error: message,
        });
      }
    }
  }

  let stateResult: StateResetResult = {
    removedFiles: [],
    absentFiles: [],
    remoteStatus: "skipped",
  };
  if (!config.skipState) {
    try {
      stateResult = await resetState(config, { fetchImpl, log });
    } catch (err) {
      hasError = true;
      stateResult = {
        removedFiles: [],
        absentFiles: [],
        remoteStatus: "skipped",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    org: config.org,
    dryRun: config.dryRun,
    repos: repoResults,
    secrets: secretResults,
    state: stateResult,
    ok: !hasError,
  };
}

export function formatSummary(summary: ResetSummary): string {
  const lines: string[] = [];
  const prefix = summary.dryRun ? "Dry-run summary" : "Demo reset summary";
  lines.push(`${prefix} (${summary.org}):`);

  if (summary.repos.length > 0) {
    lines.push("Repos:");
    for (const r of summary.repos) {
      if (r.error) {
        lines.push(`  - ${r.repo}: FAILED (${r.error})`);
      } else {
        const shaSuffix = r.baselineSha ? ` @ ${r.baselineSha.slice(0, 7)}` : "";
        lines.push(
          `  - ${r.repo}: baseline=${r.baselineAction}${shaSuffix}, closed_prs=${r.closedPrs}, deleted_branches=${r.deletedBranches.length}`,
        );
      }
    }
  }

  if (summary.secrets.length > 0) {
    lines.push("Secrets:");
    for (const s of summary.secrets) {
      if (s.error) {
        lines.push(`  - ${s.repo}/${s.secretName}: FAILED (${s.error})`);
      } else {
        lines.push(`  - ${s.repo}/${s.secretName}: ${s.status}`);
      }
    }
  }

  if (summary.state.error) {
    lines.push(`State: FAILED (${summary.state.error})`);
  } else {
    const fileNote =
      summary.state.removedFiles.length > 0
        ? `removed=${summary.state.removedFiles.length}`
        : "local=clean";
    lines.push(`State: ${fileNote}, remote=${summary.state.remoteStatus}`);
  }

  lines.push(summary.ok ? "Status: OK" : "Status: FAILED");
  return lines.join("\n");
}

function tryLoadDotEnv(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!existsSync(envPath)) {
    return;
  }
  if (typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
  }
}

async function main(): Promise<void> {
  const repoRoot = getRepoRoot();
  tryLoadDotEnv(repoRoot);

  const config = parseArgs(process.argv.slice(2), process.env, repoRoot);
  if (config.help) {
    console.log(formatHelp());
    return;
  }

  const summary = await resetDemo(config);
  console.log(formatSummary(summary));
  if (!summary.ok) {
    process.exitCode = 1;
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}

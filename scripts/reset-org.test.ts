import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type SodiumType from "libsodium-wrappers";
import {
  DEFAULT_BASELINE_TAG,
  DEFAULT_ORG,
  DEFAULT_REPOS,
  DEFAULT_SECRET_NAME,
  DEFAULT_SECRET_REPOS,
  collectRepoFiles,
  createGitHubClient,
  formatSummary,
  parseArgs,
  resetDemo,
  resetRepo,
  resetRepoSecret,
  resetState,
  sealSecret,
} from "./reset-org.ts";

const require = createRequire(import.meta.url);
const sodium: typeof SodiumType = require("libsodium-wrappers");

interface RecordedCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

type RouteHandler = (call: RecordedCall) => Response | Promise<Response>;

function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function createMockFetch(handler: RouteHandler): {
  fetchImpl: typeof fetch;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
    }
    let body: unknown = undefined;
    if (typeof init?.body === "string" && init.body.length > 0) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: RecordedCall = { method, url, headers, body };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;

  return { fetchImpl, calls };
}

describe("parseArgs", () => {
  it("uses roadmap defaults when no flags or env vars are set", () => {
    const cfg = parseArgs([], {}, "/repo");
    assert.equal(cfg.org, DEFAULT_ORG);
    assert.deepEqual(cfg.repos, [...DEFAULT_REPOS]);
    assert.equal(cfg.baselineTag, DEFAULT_BASELINE_TAG);
    assert.equal(cfg.demoDir, path.join("/repo", "demo", "repos"));
    assert.equal(cfg.secretName, DEFAULT_SECRET_NAME);
    assert.deepEqual(cfg.secretRepos, [...DEFAULT_SECRET_REPOS]);
    assert.equal(cfg.dryRun, false);
    assert.equal(cfg.seed, false);
    assert.equal(cfg.githubToken, null);
  });

  it("narrows default secretRepos when --repos is passed without --secret-repos", () => {
    const cfg = parseArgs(["--repos", "payments-api,customer-portal"], {}, "/repo");
    assert.deepEqual(cfg.repos, ["payments-api", "customer-portal"]);
    assert.deepEqual(cfg.secretRepos, ["payments-api"]);
  });

  it("supports env vars and CLI overrides", () => {
    const cfg = parseArgs(
      ["--dry-run", "--seed", "--org", "custom-org", "--state-file", "tmp/state.json"],
      {
        GITHUB_TOKEN: "tok_test",
        STATE_RESET_URL: "https://example.vercel.app/api/reset",
        STATE_RESET_TOKEN: "state_tok",
      },
      "/repo",
    );
    assert.equal(cfg.org, "custom-org");
    assert.equal(cfg.dryRun, true);
    assert.equal(cfg.seed, true);
    assert.equal(cfg.githubToken, "tok_test");
    assert.deepEqual(cfg.stateFiles, [path.join("/repo", "tmp/state.json")]);
    assert.equal(cfg.explicitStateFiles, true);
    assert.equal(cfg.stateResetUrl, "https://example.vercel.app/api/reset");
    assert.equal(cfg.stateResetToken, "state_tok");
  });

  it("throws on unknown flags or missing values", () => {
    assert.throws(() => parseArgs(["--bogus"], {}, "/repo"), /Unknown argument/);
    assert.throws(() => parseArgs(["--org"], {}, "/repo"), /Missing value for --org/);
  });
});

describe("sealSecret", () => {
  it("encrypts a secret with libsodium sealed box so it decrypts cleanly", async () => {
    await sodium.ready;
    const keypair = sodium.crypto_box_keypair();
    const pubBase64 = sodium.to_base64(keypair.publicKey, sodium.base64_variants.ORIGINAL);
    const plaintext = "br-demo-dummy-npm-token-unrotated";

    const encryptedBase64 = await sealSecret(plaintext, pubBase64);
    const cipherBytes = sodium.from_base64(encryptedBase64, sodium.base64_variants.ORIGINAL);
    const opened = sodium.crypto_box_seal_open(
      cipherBytes,
      keypair.publicKey,
      keypair.privateKey,
    );
    assert.equal(sodium.to_string(opened), plaintext);
  });
});

describe("collectRepoFiles", () => {
  it("walks nested files including dotfiles, skips .git and node_modules, and preserves executable bit", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "br-reset-files-"));
    try {
      await mkdir(path.join(tmpDir, ".github", "workflows"), { recursive: true });
      await mkdir(path.join(tmpDir, "node_modules", "pkg"), { recursive: true });
      await mkdir(path.join(tmpDir, ".git"), { recursive: true });
      await writeFile(path.join(tmpDir, ".github", "workflows", "ci.yml"), "name: CI\n");
      await writeFile(path.join(tmpDir, "package.json"), '{"name":"demo"}\n');
      await writeFile(path.join(tmpDir, "run.sh"), "#!/bin/sh\necho hi\n");
      await chmod(path.join(tmpDir, "run.sh"), 0o755);
      await writeFile(path.join(tmpDir, "node_modules", "pkg", "index.js"), "ignored");
      await writeFile(path.join(tmpDir, ".git", "HEAD"), "ref: refs/heads/main\n");

      const files = await collectRepoFiles(tmpDir);
      assert.deepEqual(
        files.map((f) => [f.path, f.mode]),
        [
          [".github/workflows/ci.yml", "100644"],
          ["package.json", "100644"],
          ["run.sh", "100755"],
        ],
      );
      assert.equal(Buffer.from(files[1].contentBase64, "base64").toString("utf8"), '{"name":"demo"}\n');
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("resetRepo", () => {
  it("closes paginated PRs, resets main to an annotated baseline tag, and deletes non-default branches", async () => {
    const { fetchImpl, calls } = createMockFetch((call) => {
      const p = new URL(call.url).pathname + new URL(call.url).search;
      if (call.method === "GET" && p === "/repos/blast-radius-demo/payments-api") {
        return jsonResponse({ default_branch: "main" });
      }
      if (call.method === "GET" && p === "/repos/blast-radius-demo/payments-api/pulls?state=open&per_page=100") {
        return jsonResponse([{ number: 12, title: "Fix pin" }], 200, {
          link: '<https://api.github.com/repos/blast-radius-demo/payments-api/pulls?state=open&per_page=100&page=2>; rel="next"',
        });
      }
      if (call.method === "GET" && p === "/repos/blast-radius-demo/payments-api/pulls?state=open&per_page=100&page=2") {
        return jsonResponse([{ number: 13, title: "Second PR" }]);
      }
      if (call.method === "PATCH" && /\/pulls\/\d+$/.test(p)) {
        return jsonResponse({ state: "closed" });
      }
      if (call.method === "GET" && p === "/repos/blast-radius-demo/payments-api/git/ref/heads/main") {
        return jsonResponse({ ref: "refs/heads/main", object: { sha: "dirty111", type: "commit" } });
      }
      if (call.method === "GET" && p === "/repos/blast-radius-demo/payments-api/git/ref/tags/demo-baseline") {
        return jsonResponse({ ref: "refs/tags/demo-baseline", object: { sha: "tagobj999", type: "tag" } });
      }
      if (call.method === "GET" && p === "/repos/blast-radius-demo/payments-api/git/tags/tagobj999") {
        return jsonResponse({ object: { sha: "base000", type: "commit" } });
      }
      if (call.method === "PATCH" && p === "/repos/blast-radius-demo/payments-api/git/refs/heads/main") {
        return jsonResponse({ ref: "refs/heads/main", object: { sha: "base000", type: "commit" } });
      }
      if (call.method === "GET" && p === "/repos/blast-radius-demo/payments-api/branches?per_page=100") {
        return jsonResponse([
          { name: "main" },
          { name: "devin/fix-date-utils" },
          { name: "already-gone" },
        ]);
      }
      if (call.method === "DELETE" && p === "/repos/blast-radius-demo/payments-api/git/refs/heads/devin/fix-date-utils") {
        return new Response(null, { status: 204 });
      }
      if (call.method === "DELETE" && p === "/repos/blast-radius-demo/payments-api/git/refs/heads/already-gone") {
        return jsonResponse({ message: "Reference does not exist" }, 422);
      }
      throw new Error(`Unexpected request: ${call.method} ${p}`);
    });

    const gh = createGitHubClient("tok", "https://api.github.com", fetchImpl);
    const config = parseArgs(["--repos", "payments-api"], { GITHUB_TOKEN: "tok" }, "/repo");
    const result = await resetRepo(gh, config, "payments-api", () => {});

    assert.equal(result.closedPrs, 2);
    assert.equal(result.baselineAction, "reset");
    assert.equal(result.baselineSha, "base000");
    assert.deepEqual(result.deletedBranches, ["devin/fix-date-utils"]);

    const forceUpdate = calls.find(
      (c) => c.method === "PATCH" && c.url.endsWith("/git/refs/heads/main"),
    );
    assert.deepEqual(forceUpdate?.body, { sha: "base000", force: true });
    assert.equal(
      calls.some((c) => c.method === "DELETE" && c.url.endsWith("/heads/main")),
      false,
    );
  });

  it("seeds an empty repo from local demo/repos/<repo> and creates the baseline tag", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "br-reset-seed-"));
    try {
      const repoDir = path.join(tmpRoot, "demo", "repos", "invoice-worker");
      await mkdir(repoDir, { recursive: true });
      await writeFile(path.join(repoDir, "package.json"), '{"name":"invoice-worker"}\n');

      let blobCount = 0;
      const { fetchImpl, calls } = createMockFetch((call) => {
        const p = new URL(call.url).pathname + new URL(call.url).search;
        if (call.method === "GET" && p === "/repos/blast-radius-demo/invoice-worker") {
          return jsonResponse({ default_branch: "main" });
        }
        if (call.method === "GET" && p.includes("/pulls?")) {
          return jsonResponse([]);
        }
        if (call.method === "GET" && p.endsWith("/git/ref/heads/main")) {
          return jsonResponse({ message: "Git Repository is empty." }, 409);
        }
        if (call.method === "GET" && p.endsWith("/git/ref/tags/demo-baseline")) {
          return jsonResponse({ message: "Git Repository is empty." }, 409);
        }
        if (call.method === "PUT" && p.endsWith("/contents/.gitkeep")) {
          return jsonResponse({ content: { sha: "init1" } }, 201);
        }
        if (call.method === "POST" && p.endsWith("/git/blobs")) {
          blobCount += 1;
          return jsonResponse({ sha: `blob${blobCount}` }, 201);
        }
        if (call.method === "POST" && p.endsWith("/git/trees")) {
          return jsonResponse({ sha: "tree1" }, 201);
        }
        if (call.method === "POST" && p.endsWith("/git/commits")) {
          return jsonResponse({ sha: "commit1" }, 201);
        }
        if (call.method === "PATCH" && p.endsWith("/git/refs/heads/main")) {
          return jsonResponse({ ref: "refs/heads/main", object: { sha: "commit1" } });
        }
        if (call.method === "POST" && p.endsWith("/git/refs")) {
          return jsonResponse({ ref: "refs/tags/demo-baseline", object: { sha: "commit1" } }, 201);
        }
        if (call.method === "GET" && p.includes("/branches?")) {
          return jsonResponse([{ name: "main" }]);
        }
        throw new Error(`Unexpected request: ${call.method} ${p}`);
      });

      const gh = createGitHubClient("tok", "https://api.github.com", fetchImpl);
      const config = parseArgs(["--seed", "--repos", "invoice-worker"], { GITHUB_TOKEN: "tok" }, tmpRoot);
      const result = await resetRepo(gh, config, "invoice-worker", () => {});

      assert.equal(result.baselineAction, "seeded");
      assert.equal(result.baselineSha, "commit1");
      assert.equal(blobCount, 1);

      const bootstrapCall = calls.find(
        (c) => c.method === "PUT" && c.url.endsWith("/contents/.gitkeep"),
      );
      assert.equal((bootstrapCall?.body as Record<string, unknown>).branch, undefined);
      const treeCall = calls.find((c) => c.method === "POST" && c.url.endsWith("/git/trees"));
      assert.equal((treeCall?.body as Record<string, unknown>).base_tree, undefined);
      const tagCall = calls.find((c) => c.method === "POST" && c.url.endsWith("/git/refs"));
      assert.deepEqual(tagCall?.body, { ref: "refs/tags/demo-baseline", sha: "commit1" });
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("throws when branch deletion is rejected by a ruleset with HTTP 422", async () => {
    const { fetchImpl } = createMockFetch((call) => {
      const p = new URL(call.url).pathname + new URL(call.url).search;
      if (call.method === "GET" && p === "/repos/blast-radius-demo/payments-api") {
        return jsonResponse({ default_branch: "main" });
      }
      if (call.method === "GET" && p.includes("/pulls?")) {
        return jsonResponse([]);
      }
      if (call.method === "GET" && p.endsWith("/git/ref/heads/main")) {
        return jsonResponse({ ref: "refs/heads/main", object: { sha: "base000", type: "commit" } });
      }
      if (call.method === "GET" && p.endsWith("/git/ref/tags/demo-baseline")) {
        return jsonResponse({ ref: "refs/tags/demo-baseline", object: { sha: "base000", type: "commit" } });
      }
      if (call.method === "GET" && p.includes("/branches?")) {
        return jsonResponse([{ name: "main" }, { name: "protected-branch" }]);
      }
      if (call.method === "DELETE" && p.endsWith("/git/refs/heads/protected-branch")) {
        return jsonResponse({ message: "Repository rule violations found: Cannot delete branch" }, 422);
      }
      throw new Error(`Unexpected request: ${call.method} ${p}`);
    });

    const gh = createGitHubClient("tok", "https://api.github.com", fetchImpl);
    const config = parseArgs(["--repos", "payments-api"], { GITHUB_TOKEN: "tok" }, "/repo");
    await assert.rejects(
      () => resetRepo(gh, config, "payments-api", () => {}),
      /Repository rule violations/,
    );
  });
});

describe("resetRepoSecret", () => {
  it("fetches the repo public key and uploads an encrypted Actions secret", async () => {
    await sodium.ready;
    const keypair = sodium.crypto_box_keypair();
    const pubBase64 = sodium.to_base64(keypair.publicKey, sodium.base64_variants.ORIGINAL);

    const { fetchImpl, calls } = createMockFetch((call) => {
      const p = new URL(call.url).pathname;
      if (call.method === "GET" && p === "/repos/blast-radius-demo/payments-api/actions/secrets/public-key") {
        return jsonResponse({ key_id: "key-42", key: pubBase64 });
      }
      if (call.method === "PUT" && p === "/repos/blast-radius-demo/payments-api/actions/secrets/NPM_TOKEN") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected request: ${call.method} ${p}`);
    });

    const gh = createGitHubClient("tok", "https://api.github.com", fetchImpl);
    const config = parseArgs([], { GITHUB_TOKEN: "tok" }, "/repo");
    const result = await resetRepoSecret(gh, config, "payments-api");

    assert.equal(result.status, "reset");
    const putCall = calls.find((c) => c.method === "PUT");
    const body = putCall?.body as { key_id: string; encrypted_value: string };
    assert.equal(body.key_id, "key-42");

    const opened = sodium.crypto_box_seal_open(
      sodium.from_base64(body.encrypted_value, sodium.base64_variants.ORIGINAL),
      keypair.publicKey,
      keypair.privateKey,
    );
    assert.equal(sodium.to_string(opened), config.secretValue);
  });
});

describe("resetState", () => {
  it("removes existing local state files and POSTs to STATE_RESET_URL", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "br-reset-state-"));
    try {
      const stateFile = path.join(tmpRoot, "state.json");
      await writeFile(stateFile, '{"incidentId":"inc-1"}\n');

      const { fetchImpl, calls } = createMockFetch((call) => {
        assert.equal(call.method, "POST");
        assert.equal(call.url, "https://board.example.com/api/reset");
        assert.equal(call.headers.authorization, "Bearer secret-reset-token");
        return jsonResponse({ ok: true });
      });

      const config = parseArgs(
        ["--state-file", stateFile, "--state-reset-url", "https://board.example.com/api/reset"],
        { STATE_RESET_TOKEN: "secret-reset-token" },
        tmpRoot,
      );
      const result = await resetState(config, { fetchImpl, log: () => {} });

      assert.deepEqual(result.removedFiles, [stateFile]);
      assert.equal(existsSync(stateFile), false);
      assert.equal(result.remoteStatus, "reset");
      assert.equal(calls.length, 1);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("refuses to send STATE_RESET_TOKEN over non-loopback HTTP", async () => {
    const { fetchImpl, calls } = createMockFetch(() => jsonResponse({ ok: true }));
    const config = parseArgs(
      ["--state-reset-url", "http://board.example.com/api/reset"],
      { STATE_RESET_TOKEN: "secret-reset-token" },
      "/repo",
    );
    await assert.rejects(
      () => resetState(config, { fetchImpl, log: () => {} }),
      /Refusing to send STATE_RESET_TOKEN over unencrypted/,
    );
    assert.equal(calls.length, 0);
  });

  it("rejects HTTP 302 redirects from STATE_RESET_URL instead of treating login pages as success", async () => {
    let seenRedirect: RequestRedirect | undefined;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      seenRedirect = init?.redirect;
      return new Response(null, {
        status: 302,
        headers: { location: "https://board.example.com/login" },
      });
    }) as typeof fetch;

    const config = parseArgs(
      ["--state-reset-url", "https://board.example.com/api/reset"],
      {},
      "/repo",
    );
    await assert.rejects(
      () => resetState(config, { fetchImpl, log: () => {} }),
      /redirected \(302 -> https:\/\/board\.example\.com\/login\)/,
    );
    assert.equal(seenRedirect, "manual");
  });
});

describe("resetDemo", () => {
  it("supports offline --dry-run without mutating files or requiring GITHUB_TOKEN", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "br-reset-dry-"));
    try {
      const stateFile = path.join(tmpRoot, "state.json");
      await writeFile(stateFile, '{"active":true}\n');
      const logs: string[] = [];

      const config = parseArgs(
        ["--dry-run", "--state-file", stateFile, "--state-reset-url", "https://board.example.com/api/reset"],
        {},
        tmpRoot,
      );
      const summary = await resetDemo(config, { log: (line) => logs.push(line) });

      assert.equal(summary.ok, true);
      assert.equal(summary.repos.length, 5);
      assert.equal(summary.secrets.length, 2);
      assert.equal(summary.state.remoteStatus, "dry-run");
      assert.equal(existsSync(stateFile), true);
      assert.match(formatSummary(summary), /Dry-run summary \(blast-radius-demo\)/);
      assert.match(formatSummary(summary), /Status: OK/);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("throws when GITHUB_TOKEN is missing outside --dry-run", async () => {
    const config = parseArgs([], {}, "/repo");
    await assert.rejects(() => resetDemo(config), /GITHUB_TOKEN/);
  });

  it("continues resetting remaining repos when one repo fails and marks summary not ok", async () => {
    const { fetchImpl } = createMockFetch((call) => {
      const p = new URL(call.url).pathname + new URL(call.url).search;
      if (p.includes("/payments-api")) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      if (call.method === "GET" && p === "/repos/blast-radius-demo/reporting-api") {
        return jsonResponse({ default_branch: "main" });
      }
      if (call.method === "GET" && p.includes("/pulls?")) {
        return jsonResponse([]);
      }
      if (call.method === "GET" && p.endsWith("/git/ref/heads/main")) {
        return jsonResponse({ ref: "refs/heads/main", object: { sha: "clean1", type: "commit" } });
      }
      if (call.method === "GET" && p.endsWith("/git/ref/tags/demo-baseline")) {
        return jsonResponse({ ref: "refs/tags/demo-baseline", object: { sha: "clean1", type: "commit" } });
      }
      if (call.method === "GET" && p.includes("/branches?")) {
        return jsonResponse([{ name: "main" }]);
      }
      throw new Error(`Unexpected request: ${call.method} ${p}`);
    });

    const config = parseArgs(
      ["--repos", "payments-api,reporting-api", "--skip-secrets", "--skip-state"],
      { GITHUB_TOKEN: "tok" },
      "/repo",
    );
    const summary = await resetDemo(config, { fetchImpl, log: () => {} });

    assert.equal(summary.ok, false);
    assert.equal(summary.repos.length, 2);
    assert.match(summary.repos[0].error ?? "", /404/);
    assert.equal(summary.repos[1].baselineAction, "already-clean");
    assert.match(formatSummary(summary), /Status: FAILED/);
  });
});

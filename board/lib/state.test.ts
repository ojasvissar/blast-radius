import assert from "node:assert/strict";
import test from "node:test";
import { demoIncident } from "./demo";
import { incidentSchema, summarize } from "./incident";
import { readSnapshot, StateUnavailable } from "./state";

test("unconfigured board is explicitly demo mode and matches the fixture answer key", async () => {
  const snapshot = await readSnapshot({});
  assert.equal(snapshot.mode, "demo");
  assert.deepEqual(summarize(snapshot.incident), {
    scanned: 5,
    affected: 3,
    compromisedBuilds: 2,
    unverifiableBuilds: 1,
    exposedSecrets: 1,
    merged: 0,
  });
  // Skipping is not remediation; unverifiable CI is not counted as confirmed.
  assert.equal(
    snapshot.incident.repos.find((repo) => repo.fix === "skipped")?.exposure,
    "affected",
  );
});

test("live state is fetched uncached with server-only authorization; private fields are stripped", async () => {
  const upstream = {
    ...demoIncident,
    phone: "+1-202-555-0101",
    token: "test-only",
    repos: demoIncident.repos.map((repo) => ({
      ...repo,
      phone: "+1-202-555-0101",
    })),
  };
  const snapshot = await readSnapshot(
    {
      BOARD_STATE_URL: "https://state.example/incident",
      BOARD_STATE_TOKEN: "test-only",
    },
    async (url, init) => {
      assert.equal(String(url), "https://state.example/incident");
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.redirect, "error");
      assert.equal(
        new Headers(init?.headers).get("Authorization"),
        "Bearer test-only",
      );
      assert.ok(init?.signal);
      return Response.json(upstream);
    },
  );
  assert.equal(snapshot.mode, "live");
  assert.ok(!JSON.stringify(snapshot).includes("test-only"));
  assert.ok(!JSON.stringify(snapshot).includes("555-0101"));
});

test("live failures, invalid schemas and timeouts never silently fall back to staged data", async (t) => {
  const responses = [
    () =>
      Promise.resolve(
        new Response("private upstream response", { status: 500 }),
      ),
    () => Promise.resolve(Response.json({ id: "incomplete" })),
    () => Promise.resolve(new Response("not json")),
    () =>
      Promise.reject(
        new DOMException("private timeout details", "TimeoutError"),
      ),
  ];
  for (const [index, fetchState] of responses.entries()) {
    await t.test(`failure ${index + 1}`, async () => {
      await assert.rejects(
        readSnapshot(
          { BOARD_STATE_URL: "https://state.example/incident" },
          fetchState,
        ),
        (error: unknown) => {
          assert.ok(error instanceof StateUnavailable);
          assert.equal(
            error.message,
            "The incident feed is unavailable. Retrying automatically.",
          );
          return true;
        },
      );
    });
  }
});

test("rejects insecure remote endpoints but permits loopback development", async () => {
  let called = false;
  await assert.rejects(
    readSnapshot(
      { BOARD_STATE_URL: "http://state.example/incident" },
      async () => {
        called = true;
        return Response.json(demoIncident);
      },
    ),
    StateUnavailable,
  );
  assert.equal(called, false);
  const snapshot = await readSnapshot(
    { BOARD_STATE_URL: "http://127.0.0.1:3401/incident" },
    async () => Response.json(demoIncident),
  );
  assert.equal(snapshot.mode, "live");
});

test("rejects executable or misleading external links and unknown statuses", () => {
  const first = demoIncident.repos[0];
  for (const url of [
    "javascript:alert(1)",
    "https://github.com.evil.example/a/b/pull/1",
    "https://example.com/a/b/pull/1",
  ]) {
    assert.equal(
      incidentSchema.safeParse({
        ...demoIncident,
        repos: [{ ...first, pr: { number: 1, ci: "passed", url } }],
      }).success,
      false,
    );
  }
  assert.equal(
    incidentSchema.safeParse({ ...demoIncident, status: "all_good" }).success,
    false,
  );
});

test("resolved state updates the counters without discarding affected history", () => {
  const closed = incidentSchema.parse({
    ...demoIncident,
    status: "closed",
    secrets: demoIncident.secrets.map((secret) => ({
      ...secret,
      status: "rotated",
    })),
    repos: demoIncident.repos.map((repo) =>
      repo.name === "payments-api" ? { ...repo, fix: "merged" } : repo,
    ),
  });
  assert.equal(summarize(closed).exposedSecrets, 0);
  assert.equal(summarize(closed).merged, 1);
  assert.equal(summarize(closed).affected, 3);
});

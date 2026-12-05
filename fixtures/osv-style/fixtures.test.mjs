import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const readFixture = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const runs = JSON.parse(readFixture("ci-runs.json"));
const [advisory] = JSON.parse(readFixture("advisory-feed.json"));
const [affected] = advisory.affected;
const { start, end } = advisory.database_specific.attack_window;

test("the CI run index matches the staged log files", () => {
  const logPaths = [];
  const runKeys = new Set();
  for (const run of runs) {
    const key = `${run.repo}#${run.runId}`;
    assert.ok(!runKeys.has(key), `duplicate run: ${key}`);
    runKeys.add(key);
    assert.ok(run.workflow);
    assert.match(run.commitSha, /^[a-f0-9]{40}$/);
    assert.ok(Date.parse(run.startedAt) < Date.parse(run.finishedAt), key);
    if (!run.logExists) {
      assert.equal(run.logPath, null, key);
      continue;
    }
    assert.equal(run.logPath, `ci-logs/${run.runId}.txt`);
    logPaths.push(run.logPath);
    const log = readFixture(run.logPath);
    assert.ok(log.includes(`Syncing repository: ${run.repo}\n`), key);
    assert.ok(log.includes(` ${run.commitSha}\n`), key);
    for (const line of log.trimEnd().split("\n")) {
      const at = Date.parse(line.split(" ", 1)[0]);
      assert.ok(Date.parse(run.startedAt) <= at && at <= Date.parse(run.finishedAt), line);
    }
  }
  const actualPaths = readdirSync(new URL("ci-logs/", import.meta.url));
  assert.deepEqual(logPaths.sort(), actualPaths.map((name) => `ci-logs/${name}`).sort());
});

test("the advisory and CI fixtures reproduce the staged incident scope", () => {
  const windowStart = Date.parse(start);
  const windowEnd = Date.parse(end);
  assert.ok(windowStart < windowEnd);
  assert.equal(advisory.database_specific.staged, true);
  assert.equal(affected.package.name, "@br-demo/date-utils");
  assert.deepEqual(affected.versions, ["1.4.1"]);
  assert.deepEqual(affected.ranges, [
    { type: "SEMVER", events: [{ introduced: "1.4.1" }, { fixed: "1.4.2" }] },
  ]);

  const confirmed = [];
  const presumed = [];
  const exposed = [];
  const affectedRepos = new Set();
  for (const run of runs) {
    if (!run.logExists) {
      if (Date.parse(run.startedAt) < windowEnd && Date.parse(run.finishedAt) > windowStart) {
        presumed.push(run.runId);
        affectedRepos.add(run.repo);
      }
      continue;
    }
    const log = readFixture(run.logPath);
    const installStep = log.match(/^(\S+) ##\[group\]Run npm ci\n([\s\S]*?)^\S+ ##\[endgroup\]$/m);
    assert.ok(installStep, `missing npm ci step for ${run.runId}`);
    const installAt = Date.parse(installStep[1]);
    const versionPrefix = `└── ${affected.package.name}@`;
    const versionLine = log.split("\n").find((line) => line.includes(versionPrefix));
    assert.ok(versionLine, `missing installed package for ${run.runId}`);
    if (installAt < windowStart || installAt >= windowEnd) continue;
    if (!affected.versions.includes(versionLine.split(versionPrefix)[1])) continue;
    confirmed.push(run.runId);
    affectedRepos.add(run.repo);
    if (/^\S+\s+NPM_TOKEN: \*\*\*$/m.test(installStep[2])) exposed.push(run.runId);
  }

  assert.equal(new Set(runs.map(({ repo }) => repo)).size, 5);
  assert.deepEqual([...affectedRepos].sort(), [
    "blast-radius-demo/invoice-worker",
    "blast-radius-demo/legacy-billing",
    "blast-radius-demo/payments-api",
  ]);
  assert.deepEqual(confirmed, [4102, 4104]);
  assert.deepEqual(presumed, [4103]);
  assert.deepEqual(exposed, [4102, 4104]);
});

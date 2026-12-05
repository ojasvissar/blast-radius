import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { findPackageMatches, parseLockfile, parsePnpmLock } from "./any-lockfile.ts";

const dateUtils = "@br-demo/date-utils";

test("pnpm v9 preserves importer locations, aliased names, and peer-specific snapshots", () => {
  const packages = parsePnpmLock(`
lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      wrapper: { specifier: '1.0.0', version: '1.0.0(peer@2.0.0)' }
  apps/api:
    devDependencies:
      date-alias: { specifier: 'npm:@br-demo/date-utils@1.4.2', version: '@br-demo/date-utils@1.4.2' }
    optionalDependencies:
      wrapper: { specifier: '1.0.0', version: '1.0.0(peer@3.0.0)' }
      sibling: { specifier: 'workspace:*', version: 'link:../sibling' }
packages:
  wrapper@1.0.0: {}
  '@br-demo/date-utils@1.4.1': {}
  '@br-demo/date-utils@1.4.2': {}
snapshots:
  wrapper@1.0.0(peer@2.0.0):
    dependencies:
      '@br-demo/date-utils': '1.4.1(fixture-peer@1.0.0)'
  wrapper@1.0.0(peer@3.0.0):
    optionalDependencies:
      '@br-demo/date-utils': '1.4.1(fixture-peer@2.0.0)'
  '@br-demo/date-utils@1.4.1(fixture-peer@1.0.0)': {}
  '@br-demo/date-utils@1.4.1(fixture-peer@2.0.0)': {}
  '@br-demo/date-utils@1.4.2': {}
`);
  const [alias] = findPackageMatches(packages, dateUtils, "1.4.2");
  assert.deepEqual([alias.path, alias.direct, alias.dev], ["apps/api/node_modules/date-alias", true, true]);
  const matches = findPackageMatches(packages, dateUtils, "1.4.1");
  assert.equal(matches.length, 2);
  assert.equal(new Set(matches.map(({ path }) => path)).size, 2);
  assert.deepEqual(matches.map(({ direct, dev, optional, dependencyChain }) =>
    [direct, dev, optional, dependencyChain?.[0]]), [
    [false, false, false, "node_modules/wrapper"],
    [false, false, true, "apps/api/node_modules/wrapper"],
  ]);
  assert.equal(packages.find(({ name }) => name === "sibling")?.version, null);
  assert.equal(findPackageMatches(packages, "wrapper", "1.0.0").length, 2);
});

test("pnpm v9 combines dev and optional flags across paths and stops on cycles", () => {
  const packages = parsePnpmLock(`
lockfileVersion: 9
importers:
  .:
    dependencies:
      a: { version: '1.0.0' }
    devDependencies:
      b: { version: '1.0.0' }
snapshots:
  a@1.0.0:
    optionalDependencies: { shared: '1.0.0' }
  b@1.0.0:
    dependencies: { middle: '1.0.0' }
  middle@1.0.0:
    dependencies: { shared: '1.0.0' }
  shared@1.0.0:
    dependencies: { middle: '1.0.0' }
`);
  const [shared] = findPackageMatches(packages, "shared", "1.0.0");
  assert.deepEqual([shared.dev, shared.optional], [false, false]);
  assert.deepEqual(shared.dependencyChain, ["node_modules/a", shared.path]);
});

test("pnpm v9 matches git and tarball snapshots using the package metadata version", () => {
  const packages = parsePnpmLock(`
lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      wrapper: { version: '1.0.0' }
      git-package: { version: 'git+https://example.invalid/git-package.git#cafef00d' }
packages:
  git-package@git+https://example.invalid/git-package.git#cafef00d:
    version: '1.4.1'
  tar-package@https://example.invalid/tar-package.tgz:
    version: '1.4.2'
snapshots:
  wrapper@1.0.0:
    dependencies:
      tar-package: 'https://example.invalid/tar-package.tgz(peer@2.0.0)'
  git-package@git+https://example.invalid/git-package.git#cafef00d: {}
  tar-package@https://example.invalid/tar-package.tgz(peer@2.0.0): {}
`);
  assert.deepEqual(findPackageMatches(packages, "git-package", "1.4.1").map(({ path }) => path),
    ["node_modules/git-package"]);
  const matches = findPackageMatches(packages, "tar-package", "1.4.2");
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0].dependencyChain, ["node_modules/wrapper", matches[0].path]);
});

test("pnpm parser reports malformed YAML, versions, and references", () => {
  assert.throws(() => parsePnpmLock("lockfileVersion: ["), /Invalid pnpm-lock.yaml: malformed YAML/);
  assert.throws(() => parsePnpmLock("lockfileVersion: 8"), /lockfileVersion must be 9.0/);
  assert.throws(() => parsePnpmLock("lockfileVersion: 9\nimporters: []"), /importers must be an object/);
  assert.throws(() => parsePnpmLock("lockfileVersion: 9\nimporters: {'.': {dependencies: {a: {}}}}"),
    /invalid reference for "a"/);
});

test("scans all five demo lockfiles against the incident answer key", async (t) => {
  const answerKey = {
    "payments-api": ["package-lock.json", "1.4.1", true],
    "legacy-billing": ["package-lock.json", "1.4.1", true],
    "invoice-worker": ["pnpm-lock.yaml", "1.4.1", true],
    "customer-portal": ["pnpm-lock.yaml", "1.4.0", false],
    "reporting-api": ["package-lock.json", "1.4.2", false],
  } as const;
  for (const [repo, [filename, version, affected]] of Object.entries(answerKey)) {
    await t.test(repo, async () => {
      const original = new URL(`../../demo/repos/${repo}/${filename}`, import.meta.url);
      const file = existsSync(original) ? original
        : new URL(`./__fixtures__/demo/${repo}/${filename}`, import.meta.url);
      const installed = await parseLockfile(fileURLToPath(new URL("./", file)));
      assert.deepEqual(findPackageMatches(installed, dateUtils, "*").map((match) => match.version), [version]);
      assert.equal(findPackageMatches(installed, dateUtils, "1.4.1").length > 0, affected);
      assert.deepEqual(await parseLockfile(fileURLToPath(file)), installed);
    });
  }
});

test("lockfile detection rejects a directory without a supported lockfile", async () => {
  await assert.rejects(parseLockfile(fileURLToPath(new URL("./__fixtures__/", import.meta.url))), /No supported lockfile/);
});

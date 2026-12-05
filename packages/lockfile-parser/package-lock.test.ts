import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { findPackageMatches, parsePackageLock } from "./package-lock.ts";

const dateUtils = "@br-demo/date-utils";
const fixture = (version: number) => readFileSync(new URL(`./__fixtures__/v${version}.json`, import.meta.url), "utf8");

test("v1 finds nested packages, hoisted transitives, and npm aliases with a root manifest", () => {
  const packages = parsePackageLock(JSON.parse(fixture(1)), {
    rootManifest: {
      dependencies: { wrapper: "1.0.0", [dateUtils]: "1.4.0", "local-package": "file:../local-package" },
      devDependencies: { "date-alias": "npm:@br-demo/date-utils@1.4.2" },
    },
  });
  assert.deepEqual(findPackageMatches(packages, dateUtils, "1.4.1"), [{
    name: dateUtils,
    installName: dateUtils,
    version: "1.4.1",
    path: "node_modules/wrapper/node_modules/@br-demo/date-utils",
    dev: false,
    optional: false,
    direct: false,
    dependencyChain: ["node_modules/wrapper", "node_modules/wrapper/node_modules/@br-demo/date-utils"],
  }]);
  const shared = packages.find(({ name }) => name === "shared");
  assert.equal(shared?.direct, false);
  assert.deepEqual(shared?.dependencyChain, ["node_modules/wrapper", "node_modules/shared"]);
  const [alias] = findPackageMatches(packages, dateUtils, "1.4.2");
  assert.deepEqual([alias.installName, alias.direct, alias.dev, alias.optional], ["date-alias", true, true, true]);
  assert.equal(packages.find(({ name }) => name === "local-package")?.version, null);
});

test("v1 does not guess whether a top-level installation is direct without a root manifest", () => {
  const packages = parsePackageLock(fixture(1));
  const [hoisted] = findPackageMatches(packages, dateUtils, "1.4.0");
  const [nested] = findPackageMatches(packages, dateUtils, "1.4.1");
  assert.equal(hoisted.direct, null);
  assert.equal(nested.direct, false);
  assert.equal(nested.dependencyChain, null);
});

test("v2 uses the authoritative packages table and reports optional and dev dependencies", () => {
  const packages = parsePackageLock(fixture(2));
  const [direct] = findPackageMatches(packages, dateUtils, "1.4.1");
  assert.equal(direct.direct, true);
  assert.equal(direct.optional, true);
  assert.deepEqual(direct.dependencyChain, ["node_modules/@br-demo/date-utils"]);
  const [devAlias] = findPackageMatches(packages, dateUtils, "1.4.0");
  assert.equal(devAlias.dev, true);
  assert.equal(devAlias.direct, true);
  assert.deepEqual(findPackageMatches(packages, "date-alias", "1.4.0"), []);
  assert.deepEqual(findPackageMatches(packages, dateUtils, "1.4.2"), []);
});

test("v3 follows workspace links and resolves nested copies from the workspace target", () => {
  const packages = parsePackageLock(fixture(3));
  const workspace = packages.find(({ name }) => name === "@br-demo/app");
  assert.equal(workspace?.version, "2.0.0");
  assert.equal(workspace?.direct, true);
  assert.equal(workspace?.path, "node_modules/@br-demo/app");
  assert.equal(packages.some(({ path }) => path === "packages/app"), false);
  const local = packages.find(({ name }) => name === "local-helper");
  assert.deepEqual(local?.dependencyChain, ["node_modules/wrapper", "node_modules/local-helper"]);

  const matches = findPackageMatches(packages, dateUtils, [">=1.4.1 <1.4.2", "1.4.1"]);
  assert.deepEqual(matches.map(({ path, direct, dev, dependencyChain }) => ({ path, direct, dev, dependencyChain })), [
    {
      path: "node_modules/date-alias",
      direct: false,
      dev: false,
      dependencyChain: ["node_modules/wrapper", "node_modules/date-alias"],
    },
    {
      path: "packages/app/node_modules/@br-demo/date-utils",
      direct: false,
      dev: true,
      dependencyChain: ["node_modules/@br-demo/app", "packages/app/node_modules/@br-demo/date-utils"],
    },
  ]);
  assert.equal(findPackageMatches(packages, dateUtils, "^1.4.0").length, 3);
});

test("accepts empty projects and terminates when dependencies point to one another", () => {
  assert.deepEqual(parsePackageLock({ lockfileVersion: 1 }), []);
  assert.deepEqual(parsePackageLock({ lockfileVersion: 3, packages: {} }), []);
  const packages = parsePackageLock({
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { a: "1.0.0" } },
      "node_modules/a": { version: "1.0.0", dependencies: { b: "1.0.0" } },
      "node_modules/b": { version: "1.0.0", dependencies: { a: "1.0.0" } },
    },
  });
  assert.deepEqual(packages[1].dependencyChain, ["node_modules/a", "node_modules/b"]);
});

test("v3 omits a backing package under node_modules unless it is independently reachable", () => {
  const packages = {
    "": { dependencies: { "linked-date": "file:node_modules/date-utils" } },
    "node_modules/linked-date": { link: true, resolved: "node_modules/date-utils" },
    "node_modules/date-utils": { name: dateUtils, version: "1.4.1" },
  };
  const inventory = () => findPackageMatches(parsePackageLock({ lockfileVersion: 3, packages }), dateUtils, "1.4.1")
    .map(({ path }) => path);
  assert.deepEqual(inventory(), ["node_modules/linked-date"]);
  Object.assign(packages[""].dependencies, { "date-utils": "npm:@br-demo/date-utils@1.4.1" });
  assert.deepEqual(inventory(), ["node_modules/linked-date", "node_modules/date-utils"]);
});

test("v3 infers the actual name of a linked npm package when its name is omitted", () => {
  const packages = parsePackageLock({
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { "linked-date": "file:../vendor/node_modules/@br-demo/date-utils" } },
      "node_modules/linked-date": { link: true, resolved: "../vendor/node_modules/@br-demo/date-utils" },
      "../vendor/node_modules/@br-demo/date-utils": { version: "1.4.1" },
    },
  });
  assert.deepEqual(findPackageMatches(packages, dateUtils, "1.4.1").map(({ installName, path }) => [installName, path]),
    [["linked-date", "node_modules/linked-date"]]);
});

test("v3 reads backing metadata from non-install paths under node_modules", () => {
  const packages = parsePackageLock({
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { "linked-date": "file:node_modules/.cache/source" } },
      "node_modules/linked-date": { link: true, resolved: "node_modules/.cache/source" },
      "node_modules/.cache/source": { name: dateUtils, version: "1.4.1" },
    },
  });
  assert.deepEqual(findPackageMatches(packages, dateUtils, "1.4.1").map(({ path }) => path), ["node_modules/linked-date"]);
});

test("v3 reads project metadata from a link to the root", () => {
  const packages = parsePackageLock({
    lockfileVersion: 3,
    packages: {
      "": { name: dateUtils, version: "1.4.1", dependencies: { self: "file:." } },
      "node_modules/self": { link: true, resolved: "" },
    },
  });
  assert.deepEqual(findPackageMatches(packages, dateUtils, "1.4.1").map(({ path, direct }) => [path, direct]),
    [["node_modules/self", true]]);
});

test("v3 does not follow an incompatible peer in a legacy-peer-deps lockfile", () => {
  const packages = {
    "": { dependencies: { wrapper: "1.0.0" } },
    "node_modules/wrapper": {
      version: "1.0.0",
      dependencies: { bridge: "1.0.0" },
      peerDependencies: { [dateUtils]: "^1.0.0" },
    },
    "node_modules/bridge": { version: "1.0.0", dependencies: { [dateUtils]: "2.0.0" } },
    "node_modules/@br-demo/date-utils": { version: "2.0.0" },
  };
  const chain = () => findPackageMatches(parsePackageLock({ lockfileVersion: 3, packages }), dateUtils, "2.0.0")[0]
    .dependencyChain;
  assert.deepEqual(chain(), ["node_modules/wrapper", "node_modules/bridge", "node_modules/@br-demo/date-utils"]);
  packages["node_modules/wrapper"].peerDependencies[dateUtils] = "^2.0.0";
  assert.deepEqual(chain(), ["node_modules/wrapper", "node_modules/@br-demo/date-utils"]);
});

test("v3 retains an overridden peer as a fallback when no compatible chain reaches it", () => {
  const packages = parsePackageLock({
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { wrapper: "1.0.0" } },
      "node_modules/wrapper": { version: "1.0.0", peerDependencies: { [dateUtils]: "^1.0.0" } },
      "node_modules/@br-demo/date-utils": { version: "2.0.0" },
    },
  });
  const [peer] = findPackageMatches(packages, dateUtils, "2.0.0");
  assert.deepEqual(peer.dependencyChain, ["node_modules/wrapper", "node_modules/@br-demo/date-utils"]);
});

test("rejects malformed JSON, unsupported formats, invalid metadata and link targets", () => {
  assert.throws(() => parsePackageLock("{"), /Invalid package-lock.json: malformed JSON/);
  assert.throws(() => parsePackageLock([]), /lockfile must be an object/);
  assert.throws(() => parsePackageLock({ lockfileVersion: 4 }), /lockfileVersion must be 1, 2, or 3/);
  assert.throws(() => parsePackageLock({ lockfileVersion: 3, packages: [] }), /packages must be an object/);
  assert.throws(() => parsePackageLock({ lockfileVersion: 1, dependencies: { a: { version: 42 } } }),
    /dependencies\["a"\]\.version must be a nonempty string/);
  assert.throws(() => parsePackageLock({
    lockfileVersion: 3,
    packages: { "node_modules/a": { link: true, resolved: "packages/a" } },
  }), /references missing link target "packages\/a"/);
  assert.throws(() => parsePackageLock({
    lockfileVersion: 3,
    packages: { "node_modules/a": { link: true, resolved: "node_modules/a" } },
  }), /cyclic link target/);
  assert.throws(() => findPackageMatches([], dateUtils, "latest"), /Invalid semver range/);
});

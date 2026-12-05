import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { advisories } from "../fixtures/advisories";
import { builds } from "../fixtures/ci/builds";
import { parseOwners } from "../agent/lib/owners";
import { assessBuilds } from "../tools/scanner/ci";
import { findPackage, parsePackageLock } from "../tools/scanner/lockfile";
import { scan } from "../tools/scanner/scan";
import { assessRisk } from "../tools/risk/score";
import { pinFiles } from "../tools/fixers/pin";

const advisory = advisories[0];
const owners = parseOwners(readFileSync("owners.yaml", "utf8"));
const names = ["payments-api", "web-storefront", "legacy-billing", "auth-service", "docs-site"];
const files = (repo: string) => ({
  repo,
  lockfile: readFileSync(`demo/repos/${repo}/package-lock.json`, "utf8"),
  packageJson: readFileSync(`demo/repos/${repo}/package.json`, "utf8"),
});

describe("lockfile parsing", () => {
  it("reads v3 direct deps", () => {
    const g = parsePackageLock(files("payments-api").lockfile, "payments-api");
    expect(findPackage(g, advisory.package)).toMatchObject([{ version: "1.4.1", direct: true }]);
  });
  it("reads v3 transitive deps and dependents", () => {
    const g = parsePackageLock(files("web-storefront").lockfile, "web-storefront");
    expect(findPackage(g, advisory.package)).toMatchObject([{ version: "1.4.1", direct: false }]);
    expect(g.dependents[advisory.package]).toEqual(["@br-demo/ui-kit"]);
  });
  it("reads v1 lockfiles", () => {
    const g = parsePackageLock(files("legacy-billing").lockfile, "legacy-billing");
    expect(findPackage(g, advisory.package)).toMatchObject([{ version: "1.4.1", direct: true }]);
  });
  it("finds nested copies", () => {
    const lock = JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { a: "1" } }, "node_modules/a": { version: "1.0.0" }, "node_modules/a/node_modules/x": { version: "2.0.0" } } });
    expect(findPackage(parsePackageLock(lock, "r"), "x")).toMatchObject([{ version: "2.0.0", direct: false }]);
  });
});

describe("CI window", () => {
  const findings = assessBuilds(builds, advisory);
  it("ignores builds outside the window", () => expect(findings.map((f) => f.buildId)).not.toContain("run-470"));
  it("treats missing logs as compromised", () =>
    expect(findings.find((f) => f.buildId === "run-77")).toMatchObject({ verdict: "unverifiable" }));
  it("flags bad installs", () => expect(findings.find((f) => f.buildId === "run-481")?.verdict).toBe("ran_bad_version"));
  it("clears safe installs", () => expect(findings.find((f) => f.buildId === "run-58")?.verdict).toBe("clean"));
});

describe("scan of the five demo repos", () => {
  const repos = names.map(files);
  const report = scan(advisory, repos, builds, owners);
  it("scopes affected repos", () => {
    expect(report.affectedRepos.sort()).toEqual(["auth-service", "legacy-billing", "payments-api", "web-storefront"]);
    expect(report.findings.find((f) => f.repo === "auth-service")?.fixStrategy).toBe("devin");
    expect(report.findings.find((f) => f.repo === "docs-site")?.affected).toBe(false);
  });
  it("maps exposed secrets", () => expect(report.exposedSecrets).toEqual(["NPM_TOKEN"]));
  it("ranks risk and next targets", () => {
    const { ranking, nextTargets } = assessRisk(report, repos);
    expect(ranking[0].repo).not.toBe("docs-site");
    expect(ranking.at(-1)?.repo).toBe("docs-site");
    expect(nextTargets[0]).toMatchObject({ package: "@br-demo/ui-kit", dependsOnCompromised: true });
  });
});

describe("pin fixer", () => {
  const pin = (repo: string) => pinFiles({ ...files(repo), pkg: advisory.package, badVersions: advisory.badVersions, safeVersion: advisory.safeVersion });
  it("pins direct deps", () => {
    const r = pin("payments-api");
    expect(r.mode).toBe("direct");
    expect(JSON.parse(r.packageJson).dependencies[advisory.package]).toBe("1.4.2");
    expect(findPackage(parsePackageLock(r.lockfile, "x"), advisory.package)[0].version).toBe("1.4.2");
    expect(r.lockfile).toContain("date-utils-1.4.2.tgz");
  });
  it("overrides transitive deps", () => {
    const r = pin("web-storefront");
    expect(r.mode).toBe("override");
    expect(JSON.parse(r.packageJson).overrides).toEqual({ [advisory.package]: "1.4.2" });
    expect(findPackage(parsePackageLock(r.lockfile, "x"), advisory.package)[0].version).toBe("1.4.2");
  });
  it("pins v1 lockfiles", () => {
    expect(findPackage(parsePackageLock(pin("legacy-billing").lockfile, "x"), advisory.package)[0].version).toBe("1.4.2");
  });
});

describe("scope of unrelated advisories", () => {
  it("ignores CI builds of repos that never depended on the package", () => {
    const osv = { ...advisory, id: "MAL-flatmap", package: "flatmap-stream", badVersions: ["0.1.1"], safeVersion: "" };
    const report = scan(osv, names.map(files), builds, owners);
    expect(report.affectedRepos).toEqual([]);
    expect(report.compromisedBuilds).toEqual([]);
    expect(report.exposedSecrets).toEqual([]);
  });
});

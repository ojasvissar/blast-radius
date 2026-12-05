import assert from "node:assert/strict";
import { cp, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { demoDir, install, packageName, run, tarballPath, targets, versions, withRegistry } from "./registry-helper.mjs";

const rangeTypeError = "formatDateRange expects an options object as its 3rd argument, e.g. { separator: ' - ' }";
const start = "2026-11-01";
const end = "2026-11-30";

for (const [index, version] of versions.entries()) {
  const api = await import(`../packages/date-utils/${version}/index.js`);
  assert.equal(api.PACKAGE_STATUS, ["clean", "compromised-demo-marker", "fixed"][index]);
  assert.equal(api.DEMO_ADVISORY_MARKER, version === "1.4.1" ? "BR_DEMO_COMPROMISED_VERSION_1_4_1" : undefined);
  assert.throws(() => api.formatIsoDate("invalid"), TypeError);
  assert.equal(api.formatIsoDate(api.addDays(start, 1)), "2026-11-02");
  assert.equal(api.formatDateRange(start, end), `${start} to ${end}`);
  if (version === "1.4.2") {
    assert.throws(() => api.formatDateRange(start, end, " - "), { name: "TypeError", message: rangeTypeError });
    assert.equal(api.formatDateRange(start, end, { separator: " - ", includeUtcLabel: true }), `${start} - ${end} UTC`);
  } else {
    assert.equal(api.formatDateRange(start, end, " - "), `${start} - ${end}`);
  }
}
console.log("date-utils: all three versions match the demo API and marker contract");

await withRegistry(async (registry, temp, packument) => {
  for (const { name, manager, version } of targets) {
    const source = join(demoDir, "repos", name);
    const dir = join(temp, name);
    const lockfile = await readFile(join(source, manager === "npm" ? "package-lock.json" : "pnpm-lock.yaml"), "utf8");
    const { integrity } = packument.versions[version].dist;
    assert.doesNotMatch(lockfile, /127\.0\.0\.1|localhost/i, name);
    if (manager === "npm") {
      const lock = JSON.parse(lockfile);
      assert.equal(lock.lockfileVersion, 3, name);
      assert.equal(lock.packages[""].dependencies[packageName], version, name);
      const entry = lock.packages[`node_modules/${packageName}`];
      assert.equal(entry.version, version, name);
      assert.equal(entry.integrity, integrity, name);
      assert.equal(entry.resolved, "https://registry.npmjs.org" + tarballPath(version), name);
    } else {
      assert.match(lockfile, /^lockfileVersion: '9\.0'$/m, name);
      assert.ok(lockfile.includes(`'${packageName}':\n        specifier: ${version}\n        version: ${version}`), name);
      assert.ok(lockfile.includes(`'${packageName}@${version}':\n    resolution: {integrity: ${integrity}}`), name);
    }

    await cp(source, dir, { recursive: true, filter: (path) => !["node_modules", ".git"].includes(basename(path)) });
    if (manager === "npm") {
      const [, ...flags] = install(manager, registry, temp, []);
      await run(manager, ["ci", ...flags], dir);
    } else {
      await run(manager, install(manager, registry, temp, ["--frozen-lockfile"]), dir);
    }
    await run(manager, ["test"], dir);
    console.log(`${name}: ${manager} lockfile resolves ${version}; baseline tests passed`);

    if (version !== "1.4.1") continue;

    const manifestPath = join(dir, "package.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.dependencies[packageName] = "1.4.2";
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    await run(manager, install(manager, registry, temp, manager === "pnpm" ? ["--no-frozen-lockfile"] : []), dir);

    if (name === "invoice-worker") {
      await assert.rejects(run(manager, ["test"], dir), (error) =>
        error.code === 1 && error.stdout.includes("TypeError") && error.stdout.includes(rangeTypeError));
      console.log(`${name}: 1.4.2 pin correctly failed with TypeError: ${rangeTypeError}`);

      const invoicePath = join(dir, "src", "invoice.js");
      const invoice = await readFile(invoicePath, "utf8");
      const fixedInvoice = invoice.replace('formatDateRange(start, end, " - ")',
        'formatDateRange(start, end, { separator: " - " })');
      assert.notEqual(fixedInvoice, invoice);
      await writeFile(invoicePath, fixedInvoice);
      await run(manager, ["test"], dir);
      console.log(`${name}: tests passed after updating the call site`);
    } else {
      await run(manager, ["test"], dir);
      console.log(`${name}: tests passed after pin-only upgrade to 1.4.2`);
    }
  }
});

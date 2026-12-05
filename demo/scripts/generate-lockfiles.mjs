import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { demoDir, install, packageName, run, tarballPath, targets, withRegistry } from "./registry-helper.mjs";

await withRegistry(async (registry, temp) => {
  for (const { name, manager, version } of targets) {
    const dir = join(demoDir, "repos", name);
    const lockfile = join(dir, manager === "npm" ? "package-lock.json" : "pnpm-lock.yaml");
    await rm(lockfile, { force: true });
    await run(manager, install(manager, registry, temp, manager === "npm"
      ? ["--package-lock-only"]
      : ["--lockfile-only", "--no-frozen-lockfile"]), dir);

    if (manager === "npm") {
      const lock = JSON.parse(await readFile(lockfile, "utf8"));
      const entry = lock.packages[`node_modules/${packageName}`];
      assert.equal(entry.resolved, registry + tarballPath(version));
      entry.resolved = "https://registry.npmjs.org" + tarballPath(version);
      await writeFile(lockfile, JSON.stringify(lock, null, 2) + "\n");
    }
    console.log(`${name}: generated ${manager} lockfile`);
  }
});

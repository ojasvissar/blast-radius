import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { demoDir, install, packageName, run, tarballPath, targets, withRegistry } from "./registry-helper.mjs";

await withRegistry(async (registry, temp) => {
  for (const { name, manager, version } of targets) {
    const source = join(demoDir, "repos", name);
    const dir = join(temp, name);
    const lockfile = manager === "npm" ? "package-lock.json" : "pnpm-lock.yaml";
    await mkdir(dir);
    await copyFile(join(source, "package.json"), join(dir, "package.json"));
    await run(manager, install(manager, registry, temp, manager === "npm"
      ? ["--package-lock-only"]
      : ["--lockfile-only", "--no-frozen-lockfile"]), dir);

    let contents = await readFile(join(dir, lockfile), "utf8");
    if (manager === "npm") {
      const lock = JSON.parse(contents);
      const entry = lock.packages[`node_modules/${packageName}`];
      assert.equal(entry.resolved, registry + tarballPath(version));
      entry.resolved = "https://registry.npmjs.org" + tarballPath(version);
      contents = JSON.stringify(lock, null, 2) + "\n";
    }
    await writeFile(join(source, lockfile), contents);
    console.log(`${name}: generated ${manager} lockfile`);
  }
});

// Demo repo CI: fails when the lockfile still pins a compromised release or the code uses an API the safe release removed.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const COMPROMISED = { "@br-demo/date-utils": ["1.4.1"] };
const REMOVED_IN_1_4_2 = ["formatLegacy("];

const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const versions = [];
for (const [path, pkg] of Object.entries(lock.packages ?? {})) {
  const name = path.slice(path.lastIndexOf("node_modules/") + 13);
  if (name in COMPROMISED) versions.push([name, pkg.version]);
}
const walk = (deps) => {
  for (const [name, pkg] of Object.entries(deps ?? {})) {
    if (name in COMPROMISED) versions.push([name, pkg.version]);
    walk(pkg.dependencies);
  }
};
if (!lock.packages) walk(lock.dependencies);

let failed = false;
for (const [name, version] of versions) {
  if (COMPROMISED[name].includes(version)) {
    console.error(`FAIL lockfile pins compromised ${name}@${version}`);
    failed = true;
  }
}

const usesNew = versions.some(([n, v]) => n === "@br-demo/date-utils" && v.localeCompare("1.4.2", undefined, { numeric: true }) >= 0);
const files = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
if (usesNew) {
  for (const file of files("src")) {
    const text = readFileSync(file, "utf8");
    for (const api of REMOVED_IN_1_4_2) {
      if (text.includes(api)) {
        console.error(`FAIL ${file} calls ${api.slice(0, -1)}, removed in @br-demo/date-utils 1.4.2 (use format)`);
        failed = true;
      }
    }
  }
}

if (failed) process.exit(1);
console.log("ok: no compromised packages, no removed APIs");

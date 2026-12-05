import { isBadVersion } from "../scanner/bad-version";

export interface PinInput {
  packageJson: string;
  lockfile: string;
  pkg: string;
  badVersions: string[];
  badRanges?: string[];
  safeVersion: string;
}

export interface PinResult {
  packageJson: string;
  lockfile: string;
  changed: boolean;
  mode: "direct" | "override";
}

type Json = Record<string, any>;

/** Pins a package to its safe release in package.json and package-lock.json (v1-v3). */
export function pinFiles({ packageJson, lockfile, pkg, badVersions, badRanges, safeVersion }: PinInput): PinResult {
  const manifest = JSON.parse(packageJson) as Json;
  const lock = JSON.parse(lockfile) as Json;
  let changed = false;
  let mode: PinResult["mode"] = "override";

  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    if (manifest[field]?.[pkg] !== undefined) {
      if (manifest[field][pkg] !== safeVersion) changed = true;
      manifest[field][pkg] = safeVersion;
      mode = "direct";
      if (lock.packages?.[""]?.[field]?.[pkg] !== undefined) lock.packages[""][field][pkg] = safeVersion;
    }
  }
  if (mode === "override") {
    manifest.overrides = { ...(manifest.overrides ?? {}), [pkg]: safeVersion };
    changed = true;
  }

  const fixEntry = (entry: Json) => {
    if (!entry?.version || !isBadVersion({ badVersions, badRanges }, entry.version)) return;
    const old = entry.version as string;
    entry.version = safeVersion;
    if (typeof entry.resolved === "string") entry.resolved = entry.resolved.replace(`-${old}.tgz`, `-${safeVersion}.tgz`);
    delete entry.integrity;
    changed = true;
  };
  if (lock.packages) {
    for (const [path, entry] of Object.entries(lock.packages as Record<string, Json>)) {
      if (path.endsWith(`node_modules/${pkg}`)) fixEntry(entry);
    }
  }
  const walk = (deps?: Record<string, Json>) => {
    for (const [name, entry] of Object.entries(deps ?? {})) {
      if (name === pkg) fixEntry(entry);
      walk(entry.dependencies);
    }
  };
  if (lock.lockfileVersion === 1 || !lock.packages) walk(lock.dependencies);

  return { packageJson: JSON.stringify(manifest, null, 2) + "\n", lockfile: JSON.stringify(lock, null, 2) + "\n", changed, mode };
}

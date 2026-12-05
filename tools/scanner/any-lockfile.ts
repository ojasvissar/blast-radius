import { readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { parsePackageLock } from "./package-lock.ts";
import type { InstalledPackage, ParseOptions } from "./package-lock.ts";
import { parsePnpmLock } from "./pnpm-lock.ts";

export { findPackageMatches, parsePackageLock } from "./package-lock.ts";
export type { InstalledPackage, ParseOptions } from "./package-lock.ts";
export { parsePnpmLock } from "./pnpm-lock.ts";

async function isFile(filename: string): Promise<boolean> {
  try {
    return (await stat(filename)).isFile();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

export async function parseLockfile(location: string, options?: ParseOptions): Promise<InstalledPackage[]> {
  let filename = location;
  if ((await stat(location)).isDirectory()) {
    const files = await Promise.all(["package-lock.json", "pnpm-lock.yaml"].map(async (name) => {
      const candidate = join(location, name);
      return await isFile(candidate) ? candidate : undefined;
    }));
    const found = files.filter((file) => file !== undefined);
    if (found.length !== 1) {
      throw new Error(found.length === 0
        ? `No supported lockfile in ${location}`
        : `Multiple lockfiles in ${location}; pass the lockfile path explicitly`);
    }
    filename = found[0];
  }
  switch (basename(filename)) {
    case "package-lock.json":
      return parsePackageLock(await readFile(filename, "utf8"), options);
    case "pnpm-lock.yaml":
      return parsePnpmLock(await readFile(filename, "utf8"));
    default:
      throw new Error(`Unsupported lockfile: ${filename}`);
  }
}

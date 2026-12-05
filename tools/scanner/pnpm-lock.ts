import { posix as path } from "node:path";
import semver from "semver";
import { parse } from "yaml";
import type { InstalledPackage } from "./package-lock.ts";

type Fields = Record<string, unknown>;
type Identity = { name: string; version: string | null };
type Edge = { installName: string; ref: string; dev: boolean; optional: boolean };
type Visit = { id: string; chain: string[]; dev: boolean; optional: boolean };

function invalid(message: string): never {
  throw new Error(`Invalid pnpm-lock.yaml: ${message}`);
}

function object(value: unknown, at: string, optional = false): Fields {
  if (value === undefined && optional) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${at} must be an object`);
  return value as Fields;
}

function baseId(id: string): string {
  return id.split("(", 1)[0];
}

function identity(id: string): Identity | undefined {
  const base = baseId(id);
  const separator = base.indexOf("@", 1);
  if (separator < 1 || separator === base.length - 1) return;
  const name = base.slice(0, separator);
  if (!validName(name)) return;
  const version = base.slice(separator + 1);
  return { name, version: semver.valid(version) ? version : null };
}

function validName(name: string): boolean {
  return /^(?:@[^/@()\\\s]+\/)?[^/@()\\\s]+$/.test(name) &&
    name.split("/").every((part) => part !== "." && part !== "..");
}

function edges(data: Fields, at: string, importer: boolean): Edge[] {
  const dependencies = new Map<string, Edge>();
  const fields = importer ? ["devDependencies", "dependencies", "optionalDependencies"]
    : ["dependencies", "optionalDependencies"];
  for (const field of fields) {
    for (const [installName, value] of Object.entries(object(data[field], `${at}.${field}`, true))) {
      const ref = importer ? object(value, `${at}.${field}[${JSON.stringify(installName)}]`).version : value;
      if (!validName(installName) || typeof ref !== "string" || !ref) {
        invalid(`${at}.${field} has an invalid reference for ${JSON.stringify(installName)}`);
      }
      dependencies.set(installName, { installName, ref, dev: field === "devDependencies",
        optional: field === "optionalDependencies" });
    }
  }
  return [...dependencies.values()];
}

function resolve(edge: Edge, packages: Map<string, Identity>): { id: string; pkg: Identity } {
  const ref = edge.ref.replace(/^npm:/, "");
  const byName = `${edge.installName}@${ref}`;
  const id = packages.has(ref) || identity(ref)?.version ? ref : byName;
  const pkg = packages.get(id) ?? identity(id)!;
  return { id, pkg };
}

export function parsePnpmLock(input: string): InstalledPackage[] {
  let decoded: unknown;
  try {
    decoded = parse(input, { maxAliasCount: 0 });
  } catch {
    invalid("malformed YAML");
  }
  const lock = object(decoded, "lockfile");
  if (lock.lockfileVersion !== "9.0" && lock.lockfileVersion !== 9) invalid("lockfileVersion must be 9.0");
  const importers = object(lock.importers, "importers");
  const snapshots = object(lock.snapshots, "snapshots", true);
  const metadata = object(lock.packages, "packages", true);
  const packages = new Map<string, Identity>();
  const graph = new Map<string, Edge[]>();
  const seenBases = new Set(Object.keys(snapshots).map(baseId));
  const ids = [...Object.keys(snapshots), ...Object.keys(metadata).filter((id) => !seenBases.has(baseId(id)))];
  for (const id of ids) {
    const pkg = identity(id);
    if (!pkg) invalid(`invalid package key ${JSON.stringify(id)}`);
    if (pkg.version === null) {
      const metadataId = Object.hasOwn(metadata, id) ? id : baseId(id);
      const { version } = object(metadata[metadataId], `packages[${JSON.stringify(metadataId)}]`, true);
      if (typeof version === "string" && semver.valid(version)) pkg.version = version;
    }
    packages.set(id, pkg);
    if (Object.hasOwn(snapshots, id)) {
      const at = `snapshots[${JSON.stringify(id)}]`;
      graph.set(id, edges(object(snapshots[id], at), at, false));
    }
  }

  const result: InstalledPackage[] = [];
  const direct = new Set<string>();
  const queue: Visit[] = [];
  for (const [location, value] of Object.entries(importers)) {
    if (!location || path.isAbsolute(location) || path.normalize(location) !== location ||
        location.startsWith("../") || location === ".." || location.includes("\\") || location.endsWith("/")) {
      invalid(`invalid importer path ${JSON.stringify(location)}`);
    }
    const at = `importers[${JSON.stringify(location)}]`;
    for (const edge of edges(object(value, at), at, true)) {
      const { id, pkg } = resolve(edge, packages);
      const installedPath = path.join(location, "node_modules", edge.installName);
      const chain = [installedPath];
      result.push({ ...pkg, installName: edge.installName, path: installedPath,
        direct: true, dev: edge.dev, optional: edge.optional, dependencyChain: chain });
      direct.add(id);
      queue.push({ id, chain, dev: edge.dev, optional: edge.optional });
    }
  }

  const transitive = new Map<string, InstalledPackage>();
  const seen = new Map<string, Set<number>>();
  function traversal(visit: Visit): boolean {
    const state = Number(visit.dev) * 2 + Number(visit.optional);
    const states = seen.get(visit.id) ?? new Set<number>();
    if (states.has(state)) return false;
    states.add(state);
    seen.set(visit.id, states);
    return true;
  }
  for (const visit of queue) {
    if (!traversal(visit)) continue;
    for (const edge of graph.get(visit.id) ?? []) {
      const { id, pkg } = resolve(edge, packages);
      const installedPath = `node_modules/.pnpm/${encodeURIComponent(id)}/node_modules/${pkg.name}`;
      const dev = visit.dev || edge.dev;
      const optional = visit.optional || edge.optional;
      const chain = [...visit.chain, installedPath];
      if (!direct.has(id)) {
        const item = transitive.get(id);
        if (item) {
          item.dev &&= dev;
          item.optional &&= optional;
        } else {
          transitive.set(id, { ...pkg, installName: pkg.name, path: installedPath,
            direct: false, dev, optional, dependencyChain: chain });
        }
      }
      queue.push({ id, chain, dev, optional });
    }
  }
  for (const [id, pkg] of packages) {
    if (direct.has(id) || transitive.has(id)) continue;
    const installedPath = `node_modules/.pnpm/${encodeURIComponent(id)}/node_modules/${pkg.name}`;
    transitive.set(id, { ...pkg, installName: pkg.name, path: installedPath,
      direct: false, dev: false, optional: false, dependencyChain: null });
  }
  return [...result, ...transitive.values()];
}

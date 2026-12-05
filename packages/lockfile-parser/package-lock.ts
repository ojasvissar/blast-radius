import { posix as path } from "node:path";
import semver from "semver";

type Fields = Record<string, unknown>;

export interface InstalledPackage {
  name: string;
  installName: string;
  version: string | null;
  path: string;
  dev: boolean;
  optional: boolean;
  direct: boolean | null;
  dependencyChain: string[] | null;
}

export interface ParseOptions {
  rootManifest?: unknown;
}

interface Entry {
  backingTarget?: boolean;
  peerRanges?: Map<string, string>;
  sourcePath: string;
  names: Set<string>;
  installed: InstalledPackage;
}

const rootModules = "node_modules/";
const packageName = /^(?:@[^/@\s]+\/)?[^/@\s]+$/;
const dependencyFields = [
  "dependencies", "optionalDependencies", "peerDependencies",
];
const projectDependencyFields = [...dependencyFields, "devDependencies"];

function invalid(message: string): never {
  throw new Error(`Invalid package-lock.json: ${message}`);
}

function object(value: unknown, at: string): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    invalid(`${at} must be an object`);
  }
  return value as Fields;
}

function optionalObject(value: unknown, at: string): Fields {
  return value === undefined ? {} : object(value, at);
}

function string(value: unknown, at: string): string | undefined {
  if (value === undefined) return;
  if (typeof value !== "string" || !value.trim()) invalid(`${at} must be a nonempty string`);
  return value;
}

function flag(value: unknown, at: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") invalid(`${at} must be a boolean`);
  return value;
}

function isPackageName(name: string): boolean {
  return packageName.test(name) && !name.includes("\\") &&
    name.split("/").every((part) => part !== "." && part !== "..");
}

function dependencySpecs(data: Fields, at: string, fields: string[]): Map<string, string> {
  const specs = new Map<string, string>();
  for (const field of fields) {
    for (const [name, spec] of Object.entries(optionalObject(data[field], `${at}.${field}`))) {
      if (!isPackageName(name) || typeof spec !== "string") {
        invalid(`${at}.${field} must map package names to dependency specifiers`);
      }
      specs.set(name, spec);
    }
  }
  return specs;
}

function dependencyNames(data: Fields, at: string, fields: string[]): Set<string> {
  return new Set(dependencySpecs(data, at, fields).keys());
}

function installedName(location: string, backingTarget: boolean): string | undefined {
  const parts = location.split("/");
  const modulesIndex = parts.lastIndexOf("node_modules");
  if (modulesIndex < 0) return;
  const name = parts.slice(modulesIndex + 1).join("/");
  if (!isPackageName(name)) {
    if (backingTarget) return;
    invalid(`invalid installed package path ${JSON.stringify(location)}`);
  }
  return name;
}

function entry(
  location: string, sourcePath: string, installName: string, name: string,
  version: string | null, data: Fields, names: Set<string>, at: string,
): Entry {
  if (!isPackageName(name)) invalid(`${at} has an invalid package name`);
  return {
    sourcePath,
    names,
    installed: {
      name,
      installName,
      version,
      path: location,
      dev: flag(data.dev, `${at}.dev`),
      optional: flag(data.optional, `${at}.optional`),
      direct: null,
      dependencyChain: null,
    },
  };
}

function readLegacy(lock: Fields): Entry[] {
  const entries: Entry[] = [];
  const pending = [{ data: lock, location: "", at: "lockfile" }];
  while (pending.length > 0) {
    const { data, location, at } = pending.pop()!;
    const children = Object.entries(optionalObject(data.dependencies, `${at}.dependencies`));
    for (const [installName, value] of children) {
      const childAt = `${at}.dependencies[${JSON.stringify(installName)}]`;
      if (!isPackageName(installName)) invalid(`${childAt} has an invalid package name`);
      const child = object(value, childAt);
      const installedPath = path.join(location, rootModules, installName);
      const rawVersion = string(child.version, `${childAt}.version`);
      let name = installName;
      let version = rawVersion && semver.valid(rawVersion) ? rawVersion : null;
      if (rawVersion?.startsWith("npm:")) {
        const separator = rawVersion.lastIndexOf("@");
        name = rawVersion.slice(4, separator);
        version = rawVersion.slice(separator + 1);
        if (separator <= 4 || !semver.valid(version)) invalid(`${childAt}.version is not a pinned npm alias`);
      }
      const names = dependencyNames(child, childAt, ["requires"]);
      entries.push(entry(installedPath, installedPath, installName, name, version, child, names, childAt));
      pending.push({ data: child, location: installedPath, at: childAt });
    }
  }
  return entries;
}

function workspacePatterns(root: Fields): string[] {
  if (root.workspaces === undefined) return [];
  const patterns: unknown = Array.isArray(root.workspaces)
    ? root.workspaces
    : object(root.workspaces, 'packages[""].workspaces').packages;
  if (!Array.isArray(patterns) || patterns.some((pattern) => typeof pattern !== "string" || !pattern)) {
    invalid('packages[""].workspaces must list workspace patterns');
  }
  return patterns;
}

function isWorkspace(location: string, patterns: string[]): boolean {
  if (location.split("/").includes("node_modules")) return false;
  let matches = false;
  for (const pattern of patterns) {
    const prefix = pattern.match(/^!+/)?.[0].length ?? 0;
    const glob = pattern.slice(prefix).replaceAll("\\", "/").replace(/^\.?\/+|\/+$/g, "");
    if (path.matchesGlob(location, glob)) matches = prefix % 2 === 0;
  }
  return matches;
}

function linkLocation(resolved: string): string {
  const location = path.normalize(resolved);
  return location === "." ? "" : location;
}

function linkedPackageName(sourcePath: string, installName: string): string {
  if (!sourcePath) return installName;
  const basename = path.basename(sourcePath);
  const parent = path.basename(path.dirname(sourcePath));
  const name = parent.startsWith("@") ? `${parent}/${basename}` : basename;
  return isPackageName(name) ? name : installName;
}

function readModern(packages: Fields, root: Fields, rootNames: Set<string>): Entry[] {
  const records = new Map(Object.entries(packages).map(([location, value]) => {
    if (location && (path.isAbsolute(location) || path.normalize(location) !== location ||
        location.endsWith("/") || location.includes("\\"))) {
      invalid(`invalid package location ${JSON.stringify(location)}`);
    }
    return [location, object(value, `packages[${JSON.stringify(location)}]`)];
  }));
  const linkTargets = new Set<string>();
  for (const data of records.values()) {
    if (data.link === true && typeof data.resolved === "string") linkTargets.add(linkLocation(data.resolved));
  }
  const patterns = workspacePatterns(root);
  const entries: Entry[] = [];
  for (const [location, data] of records) {
    const backingTarget = linkTargets.has(location);
    const installName = installedName(location, backingTarget);
    if (!installName) continue;

    const at = `packages[${JSON.stringify(location)}]`;
    let sourcePath = location;
    let metadata = data;
    const visited = new Set<string>();
    while (flag(metadata.link, `packages[${JSON.stringify(sourcePath)}].link`)) {
      if (visited.has(sourcePath)) invalid(`${at} has a cyclic link target`);
      visited.add(sourcePath);
      const target = metadata.resolved === "" ? "" : string(metadata.resolved, `packages[${JSON.stringify(sourcePath)}].resolved`);
      if (target === undefined) invalid(`${at} is missing a link target`);
      sourcePath = linkLocation(target);
      const next = records.get(sourcePath);
      if (!next) invalid(`${at} references missing link target ${JSON.stringify(sourcePath)}`);
      metadata = next;
    }
    const workspace = sourcePath !== "" && sourcePath !== location && isWorkspace(sourcePath, patterns);
    if (workspace && location === rootModules + installName) {
      rootNames.add(installName);
    }

    const sourceAt = `packages[${JSON.stringify(sourcePath)}]`;
    const name = string(metadata.name, `${sourceAt}.name`) ??
      (sourcePath === location ? installName : linkedPackageName(sourcePath, installName));
    const version = string(metadata.version, `${sourceAt}.version`) ?? null;
    const fields = workspace ? projectDependencyFields : dependencyFields;
    const names = dependencyNames(metadata, sourceAt, fields.filter((field) => field !== "peerDependencies"));
    const peerRanges = new Map<string, string>();
    for (const [peer, spec] of dependencySpecs(metadata, sourceAt, ["peerDependencies"])) {
      if (names.has(peer)) continue;
      names.add(peer);
      const range = semver.validRange(spec);
      if (range) peerRanges.set(peer, range);
    }
    const item = entry(location, sourcePath, installName, name, version, metadata, names, sourceAt);
    item.backingTarget = backingTarget && sourcePath === location;
    item.peerRanges = peerRanges;
    if (data !== metadata) {
      if (data.dev !== undefined) item.installed.dev = flag(data.dev, `${at}.dev`);
      if (data.optional !== undefined) item.installed.optional = flag(data.optional, `${at}.optional`);
    }
    entries.push(item);
  }
  return entries;
}

function resolveInstalled(entries: Map<string, Entry>, from: string, name: string): Entry | undefined {
  let directory = from || ".";
  while (true) {
    if (path.basename(directory) !== "node_modules") {
      const candidate = entries.get(path.join(directory, rootModules, name));
      if (candidate) return candidate;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return;
    directory = parent;
  }
}

function trace(entries: Entry[], rootNames: Set<string> | undefined): InstalledPackage[] {
  const byPath = new Map(entries.map((item) => [item.installed.path, item]));
  const queue: Entry[] = [];
  const deferredPeers: Array<{ parent: Entry; child: Entry }> = [];
  for (const item of entries) {
    const { installed } = item;
    const topLevel = installed.path === rootModules + installed.installName;
    installed.direct = topLevel ? rootNames?.has(installed.installName) ?? null : false;
    if (installed.direct) {
      installed.dependencyChain = [installed.path];
      queue.push(item);
    }
  }
  const enqueue = (parent: Entry, child: Entry) => {
    child.installed.dependencyChain = [...parent.installed.dependencyChain!, child.installed.path];
    queue.push(child);
  };
  let next = 0;
  let nextPeer = 0;
  while (next < queue.length || nextPeer < deferredPeers.length) {
    if (next === queue.length) {
      const { parent, child } = deferredPeers[nextPeer++];
      if (!child.installed.dependencyChain) enqueue(parent, child);
      continue;
    }
    const item = queue[next++];
    for (const name of item.names) {
      const child = resolveInstalled(byPath, item.sourcePath, name);
      if (!child || child.installed.dependencyChain) continue;
      const range = item.peerRanges?.get(name);
      const version = child.installed.version;
      if (range && version && semver.valid(version) && !semver.satisfies(version, range)) {
        deferredPeers.push({ parent: item, child });
      } else {
        enqueue(item, child);
      }
    }
  }
  return entries.filter(({ backingTarget, installed }) => !backingTarget || installed.dependencyChain !== null)
    .map(({ installed }) => installed);
}

export function parsePackageLock(input: unknown, options: ParseOptions = {}): InstalledPackage[] {
  let json: unknown = input;
  if (typeof input === "string") {
    try {
      json = JSON.parse(input);
    } catch {
      invalid("malformed JSON");
    }
  }
  const lock = object(json, "lockfile");
  switch (lock.lockfileVersion) {
    case 1: {
      const names = options.rootManifest === undefined ? undefined : dependencyNames(
        object(options.rootManifest, "rootManifest"), "rootManifest", projectDependencyFields,
      );
      return trace(readLegacy(lock), names);
    }
    case 2:
    case 3: {
      const packages = object(lock.packages, "packages");
      const root = optionalObject(packages[""], 'packages[""]');
      const names = dependencyNames(root, 'packages[""]', projectDependencyFields);
      return trace(readModern(packages, root, names), packages[""] === undefined ? undefined : names);
    }
    default:
      return invalid("lockfileVersion must be 1, 2, or 3");
  }
}

export function findPackageMatches(
  packages: readonly InstalledPackage[], name: string, versions: string | readonly string[],
): InstalledPackage[] {
  const ranges = (typeof versions === "string" ? [versions] : versions).map((spec) => {
    const range = spec.trim() && semver.validRange(spec);
    if (!range) throw new Error(`Invalid semver range: ${JSON.stringify(spec)}`);
    return range;
  });
  return packages.filter(({ name: installedName, version }) => installedName === name && version !== null &&
    ranges.some((range) => semver.satisfies(version, range)));
}

/** Just enough semver to evaluate advisory ranges against lockfile versions. */
interface Parsed {
  nums: [number, number, number];
  pre: string[];
}

function parse(raw: string): Parsed | undefined {
  const m = raw.trim().replace(/^[v=]+/i, "").match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9a-z.-]+))?(?:\+.*)?$/i);
  if (!m) return undefined;
  return { nums: [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)], pre: m[4] ? m[4].split(".") : [] };
}

/** -1, 0 or 1; undefined when either side isn't a version. */
export function compare(a: string, b: string): number | undefined {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return undefined;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * GitHub advisory ranges: ">= 1.0.0, < 1.2.3", "= 1.4.1", "<= 2.0", ">= 0".
 * A comparator we can't read counts as a match: a false alarm is cheaper than a missed compromise.
 */
export function satisfiesRange(version: string, range: string): boolean {
  return range.split(",").every((part) => {
    const m = part.trim().match(/^(>=|<=|>|<|=)?\s*(\S+)$/);
    if (!m) return true;
    const c = compare(version, m[2]);
    if (c === undefined) return true;
    switch (m[1] ?? "=") {
      case ">=": return c >= 0;
      case "<=": return c <= 0;
      case ">": return c > 0;
      case "<": return c < 0;
      default: return c === 0;
    }
  });
}

export interface OsvRange {
  type: string;
  events: Array<{ introduced?: string; fixed?: string; last_affected?: string; limit?: string }>;
}

/** OSV `affected` entry: explicit versions, or SEMVER/ECOSYSTEM introduced..fixed/last_affected events. */
export function inOsvAffected(version: string, versions: string[] = [], ranges: OsvRange[] = []): boolean {
  if (versions.includes(version)) return true;
  for (const r of ranges) {
    if (r.type !== "SEMVER" && r.type !== "ECOSYSTEM") continue;
    for (let i = 0; i < r.events.length; i++) {
      const start = r.events[i].introduced;
      if (start === undefined) continue;
      if (start !== "0" && (compare(version, start) ?? 0) < 0) continue;
      const end = r.events.slice(i + 1).find((e) => e.fixed !== undefined || e.last_affected !== undefined || e.introduced !== undefined);
      if (!end || end.introduced !== undefined) return true;
      if (end.fixed !== undefined && (compare(version, end.fixed) ?? -1) < 0) return true;
      if (end.last_affected !== undefined && (compare(version, end.last_affected) ?? 0) <= 0) return true;
    }
  }
  return false;
}

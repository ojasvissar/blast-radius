import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { Incident } from "./contracts";

export interface Store {
  read(): Promise<Incident | null>;
  write(incident: Incident | null): Promise<void>;
  /** Cross-instance lock around read-modify-write. Returns the release function. */
  lock?(): Promise<() => Promise<void>>;
  /** Small side documents (e.g. the advisory watcher's state), stored next to the incident. */
  getJson<T>(key: string): Promise<T | null>;
  setJson(key: string, value: unknown): Promise<void>;
}

const KEY = "blast-radius:incident";
const LOCK = "blast-radius:incident:lock";

export class FileStore implements Store {
  constructor(readonly path: string) {}
  async read() {
    try {
      return JSON.parse(await readFile(this.path, "utf8")) as Incident | null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  async write(incident: Incident | null) {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(incident, null, 2));
    await rename(tmp, this.path);
  }
  private side(key: string) {
    return resolve(dirname(this.path), `${key.replace(/^blast-radius:/, "").replace(/[^a-z0-9_-]/gi, "_")}.json`);
  }
  async getJson<T>(key: string) {
    try {
      return JSON.parse(await readFile(this.side(key), "utf8")) as T | null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  async setJson(key: string, value: unknown) {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.side(key), JSON.stringify(value, null, 2));
  }
}

export class UpstashStore implements Store {
  constructor(readonly url: string, readonly token: string) {}
  private async call(command: unknown[]) {
    const res = await fetch(this.url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify(command),
    });
    if (!res.ok) throw new Error(`State store ${res.status}: ${await res.text()}`);
    return ((await res.json()) as { result: unknown }).result;
  }
  async read() {
    const raw = await this.call(["GET", KEY]);
    return typeof raw === "string" ? (JSON.parse(raw) as Incident | null) : null;
  }
  async write(incident: Incident | null) {
    await this.call(incident ? ["SET", KEY, JSON.stringify(incident)] : ["DEL", KEY]);
  }
  async getJson<T>(key: string) {
    const raw = await this.call(["GET", key]);
    return typeof raw === "string" ? (JSON.parse(raw) as T | null) : null;
  }
  async setJson(key: string, value: unknown) {
    await this.call(value == null ? ["DEL", key] : ["SET", key, JSON.stringify(value)]);
  }
  async lock(timeoutMs = 25_000) {
    const token = randomUUID();
    const until = Date.now() + timeoutMs;
    while ((await this.call(["SET", LOCK, token, "NX", "PX", "60000"])) !== "OK") {
      if (Date.now() > until) throw new Error("Incident state is busy; try again.");
      await new Promise((r) => setTimeout(r, 100));
    }
    return async () => {
      await this.call(["EVAL", "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0", "1", LOCK, token]);
    };
  }
}

export class MemoryStore implements Store {
  value: Incident | null = null;
  side = new Map<string, unknown>();
  async getJson<T>(key: string) {
    return this.side.has(key) ? (structuredClone(this.side.get(key)) as T) : null;
  }
  async setJson(key: string, value: unknown) {
    if (value == null) this.side.delete(key);
    else this.side.set(key, structuredClone(value));
  }
  async read() {
    return this.value ? (structuredClone(this.value) as Incident) : null;
  }
  async write(incident: Incident | null) {
    this.value = incident ? structuredClone(incident) : null;
  }
}

let override: Store | undefined;
export function setStore(store: Store | undefined) {
  override = store;
}

export function store(env: NodeJS.ProcessEnv = process.env): Store {
  if (override) return override;
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return new UpstashStore(url, token);
  if (env.VERCEL) throw new Error("Set KV_REST_API_URL and KV_REST_API_TOKEN: Vercel functions can't share a file store.");
  return new FileStore(resolve(env.BLAST_STATE_FILE || ".data/incident.json"));
}

let queue: Promise<unknown> = Promise.resolve();

/** Serializes read-modify-write within one process, and across instances when the store can lock. */
export function updateIncident<T>(fn: (incident: Incident | null) => Promise<T> | T): Promise<T> {
  const run = queue.then(async () => {
    const s = store();
    const release = await s.lock?.();
    try {
      const incident = await s.read();
      const result = await fn(incident);
      await s.write(incident);
      return result;
    } finally {
      await release?.();
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

export function replaceIncident(incident: Incident | null): Promise<void> {
  const run = queue.then(async () => {
    const s = store();
    const release = await s.lock?.();
    try {
      await s.write(incident);
    } finally {
      await release?.();
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

export async function readIncident() {
  return store().read();
}

export function logEvent(incident: Incident, kind: string, text: string, now = new Date()) {
  incident.events.push({ at: now.toISOString(), kind, text });
  if (incident.events.length > 200) incident.events.splice(0, incident.events.length - 200);
}

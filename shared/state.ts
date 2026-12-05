import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Incident } from "./contracts";

export interface Store {
  read(): Promise<Incident | null>;
  write(incident: Incident | null): Promise<void>;
}

const KEY = "blast-radius:incident";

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
}

export class MemoryStore implements Store {
  value: Incident | null = null;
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
  return new FileStore(resolve(env.BLAST_STATE_FILE || ".data/incident.json"));
}

let queue: Promise<unknown> = Promise.resolve();

/** Serializes read-modify-write within one process. */
export function updateIncident<T>(fn: (incident: Incident | null) => Promise<T> | T): Promise<T> {
  const run = queue.then(async () => {
    const s = store();
    const incident = await s.read();
    const result = await fn(incident);
    await s.write(incident);
    return result;
  });
  queue = run.catch(() => undefined);
  return run;
}

export function replaceIncident(incident: Incident | null): Promise<void> {
  const run = queue.then(() => store().write(incident));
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

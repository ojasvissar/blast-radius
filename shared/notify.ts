import { appendFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Person } from "./contracts";
import { config } from "./config";

export interface Delivery {
  to: Person;
  text: string;
  via: "conversation" | "notice" | "dry-run";
  ok: boolean;
  error?: string;
}

/**
 * Texts a person first-hand. Uses Keiki's verbatim "start a conversation" send from a dedicated
 * line, then falls back to a notice (the agent relays it in that person's thread).
 */
export async function sendText(to: Person, text: string): Promise<Delivery> {
  const c = config();
  if (!c.keikiApiKey || !c.keikiAgentId) {
    const file = resolve(process.env.BLAST_OUTBOX_FILE || ".data/outbox.jsonl");
    await mkdir(resolve(file, ".."), { recursive: true });
    await appendFile(file, JSON.stringify({ at: new Date().toISOString(), to, text }) + "\n");
    return { to, text, via: "dry-run", ok: true };
  }
  const headers = { authorization: `Bearer ${c.keikiApiKey}`, "content-type": "application/json" };
  const base = `${c.keikiApiBase}/api/v1/developer/agents/${c.keikiAgentId}`;
  const direct = await fetch(`${base}/conversations`, { method: "POST", headers, body: JSON.stringify({ phone: to.phone, text }) });
  if (direct.ok) return { to, text, via: "conversation", ok: true };
  const notice = await fetch(`${base}/notice`, {
    method: "POST",
    headers,
    body: JSON.stringify({ phone: to.phone, text: `[blast-radius relay] ${text}` }),
  });
  if (notice.ok) return { to, text, via: "notice", ok: true };
  return { to, text, via: "notice", ok: false, error: `conversation ${direct.status}, notice ${notice.status}: ${(await notice.text()).slice(0, 200)}` };
}

export async function sendAll(messages: Array<{ to: Person; text: string }>) {
  return Promise.all(messages.map((m) => sendText(m.to, m.text)));
}

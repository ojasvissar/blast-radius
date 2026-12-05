import { appendFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Person } from "./contracts";
import { config } from "./config";

export interface Delivery {
  to: Person;
  text: string;
  via: "conversation" | "dry-run";
  ok: boolean;
  error?: string;
}

/**
 * Texts a person first-hand with Keiki's verbatim "start a conversation" send. A failed send is
 * reported, never retried as a notice: notices run as silent turns, so the person would not see them.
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
  return { to, text, via: "conversation", ok: false, error: `Keiki ${direct.status}: ${(await direct.text()).slice(0, 200)}` };
}

/** Sends in parallel. Undelivered texts are reported to `reportTo` (the lead) so nobody waits on a message that never arrived. */
export async function sendAll(messages: Array<{ to: Person; text: string }>, reportTo?: Person) {
  const sent = await Promise.all(messages.map((m) => sendText(m.to, m.text).catch((e) => ({ to: m.to, text: m.text, via: "conversation" as const, ok: false, error: String(e) }))));
  const failed = [...new Set(sent.filter((d) => !d.ok && d.to.phone !== reportTo?.phone).map((d) => d.to.name))];
  if (reportTo && failed.length) {
    sent.push(await sendText(reportTo, `Couldn't text ${failed.join(", ")}. On a shared Keiki line they must text the agent once first; until then, relay to them yourself.`));
  }
  return sent;
}

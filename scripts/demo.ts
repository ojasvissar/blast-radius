// Replays the full demo against the incident engine (no LLM, no Keiki). Dry run unless GITHUB_TOKEN etc. are set.
import { handleMessage, openIncident, tick } from "../agent/lib/incident";
import { loadOwners } from "../agent/lib/owners";
import { replaceIncident } from "../shared/state";
import { resetWatch, watchOnce } from "../agent/lib/watch";
import type { Delivery } from "../shared/notify";

process.env.ESCALATION_MS ??= "8000";
process.env.BLAST_DRY_DEVIN_DELAY_MS ??= "3000";
const o = loadOwners();
const who = (phone: string) => [o.lead, o.backup, ...Object.values(o.repos).flatMap((r) => [r.owner, r.backup])].find((p) => p?.phone === phone)?.name ?? phone;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const show = (sent: Delivery[]) => sent.forEach((s) => console.log(`\n  -> text to ${s.to.name} [${s.via}]\n     ${s.text.replace(/\n/g, "\n     ")}`));
async function say(phone: string, text: string) {
  console.log(`\n${who(phone)}: ${text}`);
  const r = await handleMessage(phone, text);
  console.log(`  agent: ${r.reply.replace(/\n/g, "\n         ")}`);
  show(r.sent);
}

await replaceIncident(null);
await resetWatch();
console.log("[watch] checking advisory feeds...");
show((await watchOnce()).sent);
const judge1 = o.repos["payments-api"].owner.phone;
const judge2 = o.repos["auth-service"].owner.phone;
console.log(`${o.lead.name}: date-utils 1.4.1 is compromised`);
const opened = await openIncident(o.lead.phone, "@br-demo/date-utils", "1.4.1");
console.log(`  agent: ${opened.reply.replace(/\n/g, "\n         ")}`);
show(opened.sent);

await say(judge2, "OK 1");
await say(o.lead.phone, "skip legacy-billing, it's frozen");
await say(judge1, "OK 1");
await say(judge2, "ROTATE 4");
await sleep(Number(process.env.BLAST_DRY_DEVIN_DELAY_MS) + 200);
const t1 = await tick();
console.log(`\n[tick] ${t1.changes.join("; ") || "no changes"}`);
show(t1.sent);
const devinPr = t1.sent.find((s) => /Devin finished/.test(s.text))?.text.match(/OK (\d+)/)?.[1];
if (devinPr) await say(judge2, `OK ${devinPr}`);
console.log(`\n(${who(judge1)} stays silent on web-storefront...)`);
await sleep(Number(process.env.ESCALATION_MS) + 200);
const t2 = await tick();
console.log(`\n[tick] ${t2.changes.join("; ") || "no changes"}`);
show(t2.sent);
if (o.backup) await say(o.backup.phone, "OK 2");
await say(o.lead.phone, "CLOSE");

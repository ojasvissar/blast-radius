// One watcher pass: reads the advisory feeds, matches them against the repos and texts the lead (dry run: outbox file).
// WATCH_FEEDS=osv,github npm run watch   checks the real feeds; the default in dry run is the staged fixture.
import "./env";
import { feedsFromEnv, resetWatch, watchOnce } from "../agent/lib/watch";

if (process.argv.includes("--reset")) await resetWatch();
const feeds = feedsFromEnv();
console.log(`Feeds: ${Object.keys(feeds).join(", ") || "none"}`);
const r = await watchOnce(new Date(), feeds);
console.log(`Checked ${r.checked} new advisories; ${r.hits.length} affect our repos.`);
for (const e of r.errors) console.log(`  error: ${e}`);
for (const s of r.sent) console.log(`\n-> text to ${s.to.name} [${s.via}${s.ok ? "" : `, FAILED: ${s.error}`}]\n   ${s.text.replace(/\n/g, "\n   ")}`);

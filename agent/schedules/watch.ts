import { defineSchedule } from "eve/schedules";
import { watchOnce } from "../lib/watch";

/** Checks OSV and GitHub for new npm malware and texts the lead about matches in our repos. Vercel Hobby allows daily crons only; ping GET /board/tick?key=$TICK_SECRET&watch=1 every 5 minutes for faster alerts. */
export default defineSchedule({
  cron: "0 13 * * *",
  run({ waitUntil }) {
    waitUntil(watchOnce().catch((e) => console.error("watch failed", e)));
  },
});

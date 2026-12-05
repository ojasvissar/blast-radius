import { defineSchedule } from "eve/schedules";
import { watchOnce } from "../lib/watch";

/** Checks OSV and GitHub for new npm malware every 5 minutes and texts the lead about matches in our repos. */
export default defineSchedule({
  cron: "*/5 * * * *",
  run({ waitUntil }) {
    waitUntil(watchOnce().catch((e) => console.error("watch failed", e)));
  },
});

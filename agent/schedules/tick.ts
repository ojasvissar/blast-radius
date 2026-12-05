import { defineSchedule } from "eve/schedules";
import { tick } from "../lib/incident";

/** Polls fix PR CI, Devin sessions and approval deadlines (escalation). */
export default defineSchedule({
  cron: "* * * * *",
  run({ waitUntil }) {
    waitUntil(tick());
  },
});

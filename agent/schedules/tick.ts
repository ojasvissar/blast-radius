import { defineSchedule } from "eve/schedules";
import { tick } from "../lib/incident";

const EVERY_MS = 20_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls fix PR CI, Devin sessions and approval deadlines. Cron is per minute, so it ticks 3 times a run (every 20s). */
export default defineSchedule({
  cron: "* * * * *",
  run({ waitUntil }) {
    waitUntil(
      (async () => {
        for (let i = 0; i < 60_000 / EVERY_MS; i++) {
          if (i) await sleep(EVERY_MS);
          await tick().catch((e) => console.error("tick failed", e));
        }
      })(),
    );
  },
});

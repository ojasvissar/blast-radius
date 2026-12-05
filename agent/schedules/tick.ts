import { defineSchedule } from "eve/schedules";
import { tick } from "../lib/incident";

const EVERY_MS = 20_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls fix PR CI, Devin sessions and approval deadlines. Vercel Hobby allows daily crons only; during a live incident ping GET /board/tick?key=$TICK_SECRET every 20s. */
export default defineSchedule({
  cron: "0 12 * * *",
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

import { defineChannel, GET } from "eve/channels";
import { readIncident } from "../../shared/state";
import { boardHtml, publicState } from "../lib/board";
import { tick } from "../lib/incident";
import { watchOnce } from "../lib/watch";

/** Read-only incident board. Phone numbers are stripped. */
export default defineChannel({
  routes: [
    GET("/board/tick", async (req) => {
      const secret = process.env.TICK_SECRET;
      const params = new URL(req.url).searchParams;
      if (!secret || params.get("key") !== secret) return new Response("forbidden", { status: 403 });
      const { changes } = await tick();
      const watch = params.has("watch") ? await watchOnce() : undefined;
      return Response.json({ changes, watch: watch && { checked: watch.checked, hits: watch.hits.length, errors: watch.errors } }, { headers: { "cache-control": "no-store" } });
    }),
    GET("/board", async () => new Response(boardHtml(), { headers: { "content-type": "text/html; charset=utf-8" } })),
    GET("/board/state", async () => Response.json(publicState(await readIncident()), { headers: { "cache-control": "no-store" } })),
  ],
});

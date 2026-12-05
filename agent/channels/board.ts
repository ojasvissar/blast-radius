import { defineChannel, GET } from "eve/channels";
import { readIncident } from "../../shared/state";
import { boardHtml, publicState } from "../../board/render";

/** Read-only incident board. Phone numbers are stripped. */
export default defineChannel({
  routes: [
    GET("/board", async () => new Response(boardHtml(), { headers: { "content-type": "text/html; charset=utf-8" } })),
    GET("/board/state", async () => Response.json(publicState(await readIncident()), { headers: { "cache-control": "no-store" } })),
  ],
});

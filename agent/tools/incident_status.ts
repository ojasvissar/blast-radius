import { defineTool } from "eve/tools";
import { z } from "zod";
import { status } from "../lib/incident";

export default defineTool({
  description: "Refresh CI, Devin and escalation state, then return the current incident summary.",
  inputSchema: z.object({}),
  async execute() {
    return { reply: await status() };
  },
});

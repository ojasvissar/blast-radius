import { defineTool } from "eve/tools";
import { z } from "zod";
import { openIncident } from "../lib/incident";

export default defineTool({
  description:
    "Open a supply-chain incident when the lead reports a compromised npm package. Scans the demo repos and CI window, opens fix PRs, starts Devin for hard repos, and texts owners. Returns the scope text to send back.",
  inputSchema: z.object({
    package: z.string().min(1).describe("npm package name, e.g. @br-demo/date-utils"),
    version: z.string().optional().describe("compromised version if the lead gave one, e.g. 1.4.1"),
  }),
  async execute({ package: pkg, version }, ctx) {
    return openIncident(ctx.session.auth.current?.principalId ?? "", pkg, version);
  },
});

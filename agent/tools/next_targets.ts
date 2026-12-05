import { defineTool } from "eve/tools";
import { z } from "zod";
import { nextTargets } from "../lib/incident";

export default defineTool({
  description: "Rank affected repos by risk and list the packages most likely to be hit next, for the open incident.",
  inputSchema: z.object({}),
  async execute() {
    return nextTargets();
  },
});

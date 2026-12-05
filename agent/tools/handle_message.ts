import { defineTool } from "eve/tools";
import { z } from "zod";
import { handleMessage } from "../lib/incident";

export default defineTool({
  description:
    "Process any text about the open incident: owner approvals (OK <n>, ROTATE <n>, NO <n>) and lead commands (STATUS, SKIP <repo>, CLOSE). The sender is taken from the channel, so pass the person's message text exactly as written.",
  inputSchema: z.object({ text: z.string().describe("the person's message, verbatim") }),
  async execute({ text }, ctx) {
    return handleMessage(ctx.session.auth.current?.principalId ?? "", text);
  },
});

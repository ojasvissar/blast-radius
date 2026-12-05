import { defineTool } from "eve/tools";
import { z } from "zod";
import { isMalicious, queryOsv } from "../../tools/scanner/osv";

export default defineTool({
  description: "Look up an npm package version in the public OSV database (real historical malicious-package data).",
  inputSchema: z.object({ package: z.string().min(1), version: z.string().min(1) }),
  async execute({ package: pkg, version }) {
    const vulns = await queryOsv(pkg, version);
    return { package: pkg, version, malicious: vulns.some(isMalicious), ids: vulns.map((v) => v.id), summaries: vulns.slice(0, 3).map((v) => v.summary) };
  },
});

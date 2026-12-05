// Resets the demo: clears incident state and, with GITHUB_TOKEN, closes fix PRs, deletes fix branches and restores main.
import "./env";
import { rm } from "node:fs/promises";
import { config } from "../shared/config";
import { replaceIncident } from "../shared/state";
import { loadOwners } from "../agent/lib/owners";
import { repoFiles } from "./files";
import { gh, putFile } from "./gh";

await replaceIncident(null);
await rm(".data/outbox.jsonl", { force: true });
console.log("incident state cleared");

const c = config();
if (c.dryRun || !c.githubToken) {
  console.log("dry run: GitHub untouched");
} else {
  for (const repo of Object.keys(loadOwners().repos)) {
    const prs = await gh<Array<{ number: number; head: { ref: string } }>>("GET", `/repos/${c.githubOrg}/${repo}/pulls?state=open&per_page=100`);
    for (const pr of prs.filter((p) => p.head.ref.startsWith("br/") || p.head.ref.startsWith("devin/"))) {
      await gh("PATCH", `/repos/${c.githubOrg}/${repo}/pulls/${pr.number}`, { state: "closed" });
      await gh("DELETE", `/repos/${c.githubOrg}/${repo}/git/refs/heads/${pr.head.ref}`).catch(() => undefined);
      console.log(`closed ${repo}#${pr.number}`);
    }
    for (const [path, content] of Object.entries(repoFiles(repo))) {
      if (await putFile(c.githubOrg, repo, path, content, `reset: restore ${path}`)) console.log(`restored ${repo}/${path}`);
    }
  }
}

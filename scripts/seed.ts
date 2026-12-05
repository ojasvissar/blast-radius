// Creates the five demo repos in DEMO_GITHUB_ORG and pushes their files plus a dummy NPM_TOKEN secret.
import "./env";
import { config } from "../shared/config";
import { loadOwners } from "../agent/lib/owners";
import { rotateActionsSecret } from "../tools/secrets/rotate";
import { repoFiles } from "./files";
import { gh, putFile } from "./gh";

const c = config();
const owners = loadOwners();
for (const repo of Object.keys(owners.repos)) {
  if (!(await gh("GET", `/repos/${c.githubOrg}/${repo}`))) {
    await gh("POST", `/orgs/${c.githubOrg}/repos`, { name: repo, private: false, auto_init: true, description: "Blast Radius demo repo" });
    console.log(`created ${c.githubOrg}/${repo}`);
  }
  for (const [path, content] of Object.entries(repoFiles(repo))) {
    if (await putFile(c.githubOrg, repo, path, content, `seed: ${path}`)) console.log(`  ${repo}/${path}`);
  }
}
for (const [name, s] of Object.entries(owners.secrets)) {
  await rotateActionsSecret(name, s.repos);
  console.log(`set dummy ${name} in ${s.repos.join(", ")}`);
}

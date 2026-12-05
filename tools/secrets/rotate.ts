import { randomBytes } from "node:crypto";
import sodium from "libsodium-wrappers";
import { config } from "../../shared/config";

export interface RotationResult {
  secret: string;
  repos: string[];
  dryRun: boolean;
}

/** Replaces a dummy GitHub Actions secret with a fresh random value in each repo. The value is never returned or logged. */
export async function rotateActionsSecret(secret: string, repos: string[]): Promise<RotationResult> {
  const c = config();
  if (c.dryRun || !c.githubToken) return { secret, repos, dryRun: true };
  await sodium.ready;
  const value = `br_dummy_${randomBytes(24).toString("hex")}`;
  for (const repo of repos) {
    const base = `https://api.github.com/repos/${c.githubOrg}/${repo}/actions/secrets`;
    const headers = { authorization: `Bearer ${c.githubToken}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
    const keyRes = await fetch(`${base}/public-key`, { headers });
    if (!keyRes.ok) throw new Error(`public-key ${repo} -> ${keyRes.status}`);
    const { key, key_id } = (await keyRes.json()) as { key: string; key_id: string };
    const sealed = sodium.crypto_box_seal(sodium.from_string(value), sodium.from_base64(key, sodium.base64_variants.ORIGINAL));
    const put = await fetch(`${base}/${secret}`, {
      method: "PUT",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ encrypted_value: sodium.to_base64(sealed, sodium.base64_variants.ORIGINAL), key_id }),
    });
    if (!put.ok) throw new Error(`rotate ${secret} in ${repo} -> ${put.status}`);
  }
  return { secret, repos, dryRun: false };
}

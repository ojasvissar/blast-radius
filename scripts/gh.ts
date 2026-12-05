import { config } from "../shared/config";

export async function gh<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const c = config();
  if (!c.githubToken) throw new Error("GITHUB_TOKEN is required");
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: { authorization: `Bearer ${c.githubToken}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 404 && method === "GET") return null as T;
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (res.status === 204 ? null : await res.json()) as T;
}

export async function putFile(org: string, repo: string, path: string, content: string, message: string) {
  const existing = await gh<{ sha: string; content: string } | null>("GET", `/repos/${org}/${repo}/contents/${path}`);
  if (existing && Buffer.from(existing.content, "base64").toString("utf8") === content) return false;
  await gh("PUT", `/repos/${org}/${repo}/contents/${path}`, { message, content: Buffer.from(content).toString("base64"), ...(existing ? { sha: existing.sha } : {}) });
  return true;
}

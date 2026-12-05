export interface OsvVuln {
  id: string;
  summary?: string;
  aliases?: string[];
  published?: string;
  modified?: string;
}

/** Real lookup against https://osv.dev (no key needed). */
export async function queryOsv(name: string, version: string, fetchImpl: typeof fetch = fetch): Promise<OsvVuln[]> {
  const res = await fetchImpl("https://api.osv.dev/v1/query", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ package: { name, ecosystem: "npm" }, version }),
  });
  if (!res.ok) throw new Error(`OSV ${res.status}`);
  const body = (await res.json()) as { vulns?: OsvVuln[] };
  return (body.vulns ?? []).map(({ id, summary, aliases, published, modified }) => ({ id, summary, aliases, published, modified }));
}

export function isMalicious(v: OsvVuln) {
  return v.id.startsWith("MAL-") || /malicious|embedded malicious code/i.test(v.summary ?? "");
}

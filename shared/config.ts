export interface Config {
  dryRun: boolean;
  githubToken?: string;
  githubOrg: string;
  devinApiKey?: string;
  devinOrgId?: string;
  devinTimeoutMs: number;
  keikiApiKey?: string;
  keikiAgentId?: string;
  keikiApiBase: string;
  escalationMs: number;
  publicUrl?: string;
}

export function config(env: NodeJS.ProcessEnv = process.env): Config {
  const githubToken = env.GITHUB_TOKEN || undefined;
  return {
    dryRun: env.BLAST_DRY_RUN ? env.BLAST_DRY_RUN !== "0" : !githubToken,
    githubToken,
    githubOrg: env.DEMO_GITHUB_ORG || "blast-radius-demo",
    devinApiKey: env.DEVIN_API_KEY || undefined,
    devinOrgId: env.DEVIN_ORG_ID || undefined,
    devinTimeoutMs: Number(env.DEVIN_TIMEOUT_MS || 4 * 60_000),
    keikiApiKey: env.KEIKI_API_KEY || undefined,
    keikiAgentId: env.KEIKI_AGENT_ID || undefined,
    keikiApiBase: (env.KEIKI_API_BASE || "https://onkeiki.com").replace(/\/$/, ""),
    escalationMs: Number(env.ESCALATION_MS || 3 * 60_000),
    publicUrl: env.PUBLIC_URL || undefined,
  };
}

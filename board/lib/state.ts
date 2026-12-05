import { demoIncident } from "./demo";
import { incidentSchema, type Snapshot } from "./incident";

export class StateUnavailable extends Error {}

// Integration seam for A's shared/state.ts: expose a sanitized JSON snapshot
// from the shared store and point BOARD_STATE_URL at that server-side endpoint.
// Vercel instances must not rely on a process-local variable or writable file.
export async function readSnapshot(
  env: { BOARD_STATE_URL?: string; BOARD_STATE_TOKEN?: string } = {
    BOARD_STATE_URL: process.env.BOARD_STATE_URL,
    BOARD_STATE_TOKEN: process.env.BOARD_STATE_TOKEN,
  },
  fetchState: typeof fetch = fetch,
): Promise<Snapshot> {
  if (!env.BOARD_STATE_URL) return { mode: "demo", incident: demoIncident };

  try {
    const url = new URL(env.BOARD_STATE_URL);
    if (
      url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      )
    ) {
      throw new Error("State endpoint must use HTTPS");
    }
    const response = await fetchState(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: {
        Accept: "application/json",
        ...(env.BOARD_STATE_TOKEN
          ? { Authorization: `Bearer ${env.BOARD_STATE_TOKEN}` }
          : {}),
      },
    });
    if (!response.ok) throw new Error("State endpoint failed");
    const incident = incidentSchema.parse(await response.json());
    return { mode: "live", incident };
  } catch {
    // Never leak upstream bodies, URLs or credentials, and never replace a
    // failed live feed with a convincing-looking demo incident.
    throw new StateUnavailable(
      "The incident feed is unavailable. Retrying automatically.",
    );
  }
}

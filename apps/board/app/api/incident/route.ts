import { readSnapshot } from "../../../lib/state";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const headers = { "Cache-Control": "no-store, max-age=0" };
  try {
    return Response.json(await readSnapshot(), { headers });
  } catch {
    return Response.json(
      { error: "The incident feed is unavailable. Retrying automatically." },
      { status: 503, headers },
    );
  }
}

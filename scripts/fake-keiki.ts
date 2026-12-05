// Local stand-in for Keiki: signs keiki.turn pushes to the Eve app and implements the turn + developer endpoints it calls.
// Usage: KEIKI_SIGNING_SECRET=dev npm run fake-keiki, then: curl -XPOST localhost:4100/say -d '{"from":"+15550000001","text":"..."}'
import "./env";
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";

const PORT = Number(process.env.FAKE_KEIKI_PORT || 4100);
const BASE = `http://localhost:${PORT}`;
const DISPATCH = process.env.KEIKI_DISPATCH_URL || "http://127.0.0.1:2000/keiki/v1/dispatch";
const SECRET = process.env.KEIKI_SIGNING_SECRET || "dev";
const AGENT = process.env.KEIKI_AGENT_ID || "agent-local";
const turns = new Map<string, string>();

function log(line: string) {
  console.log(`${new Date().toLocaleTimeString()} ${line}`);
}

async function dispatch(conversationId: string, text: string) {
  const turnId = `turn-${randomUUID()}`;
  turns.set(turnId, conversationId);
  const body = JSON.stringify({
    type: "keiki.turn",
    version: 1,
    turnId,
    agentId: AGENT,
    conversationId,
    heldBack: false,
    silent: false,
    quietLoop: false,
    channel: { channel: "sms" },
    messages: [{ text, content: text, messageId: `msg-${randomUUID()}` }],
    history: [],
    context: {},
    instructions: "",
    keiki: { apiBase: `${BASE}/api/v1`, turnUrl: `${BASE}/api/v1/turns/${turnId}`, mcpUrl: `${BASE}/api/v1/harness/mcp` },
    deadline: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", SECRET).update(`${t}.${body}`).digest("hex");
  const res = await fetch(DISPATCH, {
    method: "POST",
    headers: { "content-type": "application/json", "keiki-signature": `t=${t},v1=${v1}`, "keiki-turn-id": turnId, "keiki-turn-token": `ht_${randomUUID()}` },
    body,
  });
  log(`dispatch ${conversationId} "${text}" -> ${res.status}`);
  return res.status;
}

const read = (req: import("node:http").IncomingMessage) =>
  new Promise<any>((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data ? JSON.parse(data) : {}));
  });

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const body = req.method === "POST" ? await read(req) : {};
  const json = (status: number, value: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  const turn = url.pathname.match(/^\/api\/v1\/turns\/([^/]+)\/(\w+)$/);
  if (url.pathname === "/say") return json(202, { status: await dispatch(body.from, body.text) });
  if (turn) {
    const [, id, action] = turn;
    if (action === "messages") log(`AGENT -> ${turns.get(id)}: ${body.text}`);
    if (action === "complete") log(`turn ${id.slice(0, 13)} complete (${body.status ?? "ok"})`);
    return json(200, { ok: true, messageId: `out-${randomUUID()}` });
  }
  if (url.pathname.endsWith("/conversations") && req.method === "POST") {
    log(`TEXT -> ${body.phone}: ${body.text}`);
    return json(201, { phone: body.phone, line: "+15559990000", messageId: `out-${randomUUID()}`, status: "sent" });
  }
  if (url.pathname.endsWith("/notice")) {
    await dispatch(body.phone, body.text);
    return json(200, { ok: true, conversations: 1, ran: 1, queued: 0, unavailable: 0 });
  }
  if (url.pathname.startsWith("/api/v1/harness/mcp")) return json(200, { jsonrpc: "2.0", id: body.id ?? null, result: { tools: [] } });
  json(404, { error: "not_found" });
}).listen(PORT, "127.0.0.1", () => log(`fake Keiki on ${BASE}, dispatching to ${DISPATCH}`));

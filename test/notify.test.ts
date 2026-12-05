import { afterEach, describe, expect, it, vi } from "vitest";
import { sendAll } from "../shared/notify";
import { store } from "../shared/state";

const lead = { name: "Lead", phone: "+15550000001" };
const owner = { name: "Judge 1", phone: "+15550000002" };

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.KEIKI_API_KEY;
  delete process.env.KEIKI_AGENT_ID;
});

describe("sendAll", () => {
  it("tells the lead when an owner text can't be delivered", async () => {
    process.env.KEIKI_API_KEY = "k";
    process.env.KEIKI_AGENT_ID = "a";
    const fetch = vi.fn(async (_url: string, init: { body: string }) =>
      JSON.parse(init.body).phone === owner.phone ? new Response("needs inbound first", { status: 409 }) : new Response("{}", { status: 201 }),
    );
    vi.stubGlobal("fetch", fetch);
    const sent = await sendAll([{ to: owner, text: "Reply OK 1" }], lead);
    expect(sent[0]).toMatchObject({ ok: false });
    expect(sent[1]).toMatchObject({ to: lead, ok: true });
    expect(sent[1].text).toMatch(/Couldn't text Judge 1/);
    expect(fetch.mock.calls.every(([url]) => String(url).endsWith("/conversations"))).toBe(true);
  });
});

describe("store", () => {
  it("refuses the file store on Vercel", () => {
    expect(() => store({ VERCEL: "1" })).toThrow(/KV_REST_API_URL/);
  });
});

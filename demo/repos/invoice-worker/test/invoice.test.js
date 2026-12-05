import assert from "node:assert/strict";
import test from "node:test";
import { buildInvoice } from "../src/invoice.js";

test("builds the invoice issue date and service-period label", () => {
  assert.deepEqual(buildInvoice({
    issuedAt: new Date("2026-12-01T09:00:00Z"),
    start: "2026-11-01",
    end: "2026-11-30",
  }), {
    issuedOn: "2026-12-01",
    servicePeriod: "2026-11-01 - 2026-11-30",
  });
});

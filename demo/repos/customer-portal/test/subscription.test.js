import assert from "node:assert/strict";
import test from "node:test";
import { subscriptionSummary } from "../src/subscription.js";

test("shows the upcoming renewal date and current billing period", () => {
  assert.deepEqual(subscriptionSummary({
    renewal: "2027-01-01T00:00:00Z",
    start: "2026-12-01",
    end: "2026-12-31",
  }), {
    renewsOn: "2027-01-01",
    billingPeriod: "2026-12-01 - 2026-12-31",
  });
});

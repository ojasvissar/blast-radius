import assert from "node:assert/strict";
import test from "node:test";
import { paymentSchedule } from "../src/payment-schedule.js";

test("calculates the capture deadline across a UTC month boundary", () => {
  assert.deepEqual(paymentSchedule("2026-01-31T20:00:00-05:00", 3), {
    authorizedOn: "2026-02-01",
    captureBy: "2026-02-04",
  });
});

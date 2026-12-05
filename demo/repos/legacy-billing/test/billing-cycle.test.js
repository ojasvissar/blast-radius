import assert from "node:assert/strict";
import test from "node:test";
import { billingCycle } from "../src/billing-cycle.js";

test("closes a seven-day cycle across leap day", () => {
  assert.deepEqual(billingCycle(Date.UTC(2028, 1, 26), 7), {
    openedOn: "2028-02-26",
    closesOn: "2028-03-04",
  });
});

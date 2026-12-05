import assert from "node:assert/strict";
import test from "node:test";
import { reportMetadata } from "../src/report.js";

test("returns a UTC generation date and the requested reporting interval", () => {
  assert.deepEqual(reportMetadata({
    generatedAt: "2027-01-01T00:15:00+01:00",
    start: "2026-12-01",
    end: "2026-12-31",
  }), {
    generatedOn: "2026-12-31",
    interval: "2026-12-01 - 2026-12-31",
  });
});

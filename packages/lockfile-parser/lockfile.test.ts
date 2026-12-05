import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseLockfile } from "./any-lockfile.ts";

test("finds a single lockfile in a directory when the other format is absent", async () => {
  for (const [fixture, filename] of [
    ["payments-api", "package-lock.json"],
    ["invoice-worker", "pnpm-lock.yaml"],
  ]) {
    const directory = fileURLToPath(new URL(`./__fixtures__/demo/${fixture}/`, import.meta.url));
    const installed = await parseLockfile(directory);
    assert.deepEqual(installed, await parseLockfile(join(directory, filename)));
  }
});

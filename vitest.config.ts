import { defineConfig } from "vitest/config";

// board/, scripts/, tools/scanner/ and fixtures/ also hold standalone node:test suites; they run with their own `npm test`.
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });

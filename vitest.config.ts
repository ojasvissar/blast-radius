import { defineConfig } from "vitest/config";

// apps/board, packages/* and fixtures/osv-style hold standalone node:test suites; they run with their own `npm test`.
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });

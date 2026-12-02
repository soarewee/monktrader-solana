import { defineConfig } from "vitest/config";
// Needs PG_TEST_URL (e.g. docker postgres:17-alpine on :55432). Files share one DB → run serially.
export default defineConfig({ test: { include: ["test/pg/**/*.pg.test.ts"], testTimeout: 20_000, fileParallelism: false } });

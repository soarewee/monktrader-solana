import { defineConfig } from "vitest/config";
export default defineConfig({ test: { exclude: ["test/live/**", "test/pg/**", "node_modules/**", "demo/**"] } });

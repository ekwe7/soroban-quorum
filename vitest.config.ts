import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@soroban-quorum/config": path.resolve(rootDir, "packages/config/src/index.ts"),
      "@soroban-quorum/shared": path.resolve(rootDir, "packages/shared/src/index.ts"),
      "@soroban-quorum/stellar": path.resolve(rootDir, "packages/stellar/src/index.ts"),
      "@soroban-quorum/database": path.resolve(rootDir, "packages/database/src/index.ts"),
      "@soroban-quorum/api": path.resolve(rootDir, "apps/api/src/index.ts"),
      "@soroban-quorum/worker": path.resolve(rootDir, "apps/worker/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: [
      "packages/**/*.test.ts",
      "apps/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
    testTimeout: 120000,
    hookTimeout: 120000,
    fileParallelism: false,
  },
});

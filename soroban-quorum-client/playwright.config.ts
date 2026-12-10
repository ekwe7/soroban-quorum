import fs from "node:fs";
import { defineConfig } from "@playwright/test";

const useSystemChrome = fs.existsSync("/usr/bin/google-chrome");

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: "http://localhost:5174",
    headless: true,
    ...(useSystemChrome ? { channel: "chrome" } : {}),
  },
  webServer: [
    {
      command: "pnpm --dir ../soroban-quorum-server exec tsx tests/e2e/e2e-backend-harness.ts",
      url: "http://localhost:3101/health",
      reuseExistingServer: false,
      timeout: 30_000,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command:
        "VITE_API_BASE_URL=http://localhost:3101 pnpm exec vite --port 5174 --strictPort --bypass-lock",
      url: "http://localhost:5174",
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});

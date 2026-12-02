import { defineConfig, devices } from "@playwright/test";

// Runs against the live page by default (ARUS_URL to point elsewhere). Read-only unless ARUS_E2E_WRITE=1, which also
// presses "Run the next hour" and waits for the watchtower on the testnet.
export default defineConfig({
  testDir: "e2e",
  timeout: 240_000,
  retries: 0,
  use: { baseURL: process.env.ARUS_URL ?? "https://arus.sasateguh.com", trace: "retain-on-failure" },
  projects: [
    { name: "chromium-desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1360, height: 900 } } },
    { name: "webkit-iphone13", use: { ...devices["iPhone 13"] } },
  ],
});

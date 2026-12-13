import { defineConfig } from "@playwright/test";

const tourDone = JSON.stringify({ status: "done" });

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "off",
    storageState: {
      cookies: [],
      origins: ["4173", "4174", "4175", "4176", "4177", "4178", "4179", "4188"].map((port) => ({
        origin: `http://127.0.0.1:${port}`,
        localStorage: [{ name: "nostr-scheduler.tour.v1", value: tourDone }],
      })),
    },
  },
  webServer: {
    command: "pnpm exec vite build --config web/vite.config.ts && node src/http/serve.ts",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      NOSTR_SCHEDULER_MODE: "test",
      NOSTR_SCHEDULER_DATA: "e2e/run",
      PORT: "4173",
    },
  },
});

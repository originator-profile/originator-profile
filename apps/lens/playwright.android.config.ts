import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e-android",
  webServer: [
    {
      url: "http://localhost:8080",
      command: `astro --root=${import.meta.dirname}/../inspector/dev dev`,
      reuseExistingServer: !process.env.CI,
    },
    { port: 4444, command: "geckodriver --allow-system-access" },
  ],
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["html", { open: "never" }], ["list"]],
  timeout: 120_000,
  expect: {
    toMatchSnapshot: {
      maxDiffPixels: 50,
      threshold: 0.05,
    },
  },
});

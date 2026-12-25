import { defineConfig } from "@playwright/test";
export default defineConfig({ testDir: "e2e-exp", workers: 1, fullyParallel: false, reporter: "list" });

import { test as base } from "@playwright/test";
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { adb, capture, fixSystemUi } from "./adb";

const root = path.resolve(import.meta.dirname, "..");

async function webdriver(
  method: string,
  endpoint: string,
  body?: object,
): Promise<{ sessionId?: string }> {
  const response = await fetch(`http://localhost:4444${endpoint}`, {
    method,
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(30_000),
    ...(body && { body: JSON.stringify(body) }),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${endpoint}: ${value.message}`);
  return value;
}

export const test = base.extend<{
  /** OPLENS を入れた Android 版 Firefox でページを開く */
  goto: (url: string) => Promise<void>;
}>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright は依存のない fixture にも分割代入を要求する
  goto: async ({}, use, testInfo) => {
    adb("reverse", "tcp:8080", "tcp:8080");
    fixSystemUi();

    const { sessionId } = await webdriver("POST", "/session", {
      capabilities: {
        alwaysMatch: {
          "moz:firefoxOptions": {
            androidPackage: "org.mozilla.firefox",
            androidIntentArguments: [
              ...["-a", "android.intent.action.VIEW", "-d", "about:blank"],
              // NOTE: 初回の案内を出さない
              ...["--ez", "performancetest", "true"],
            ],
          },
        },
      },
    });
    const session = `/session/${sessionId}`;

    await webdriver("POST", `${session}/moz/context`, { context: "chrome" });
    await webdriver("POST", `${session}/execute/sync`, {
      script: 'Services.locale.requestedLocales = ["ja"]',
      args: [],
    });
    await webdriver("POST", `${session}/moz/context`, { context: "content" });

    const [zip = ""] = globSync("web-ext-artifacts/*-firefox-desktop-*.zip", {
      cwd: root,
    });
    await webdriver("POST", `${session}/moz/addon/install`, {
      addon: readFileSync(path.join(root, zip), "base64"),
      temporary: true,
    });

    await use(async (url) => {
      await webdriver("POST", `${session}/url`, { url });
    });
    if (testInfo.errors.length > 0) {
      await testInfo.attach("画面", {
        body: capture(),
        contentType: "image/png",
      });
    }
    await webdriver("DELETE", session);
  },
});

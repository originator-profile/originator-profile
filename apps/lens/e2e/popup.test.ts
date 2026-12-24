import { mergeTests } from "@playwright/test";
import privateKey from "./account-key.example.priv.json" with { type: "json" };
import publicKey from "./account-key.example.pub.json" with { type: "json" };
import { test as credentialsTest } from "./credentials-fixtures";
import { test as base, expect, sidepanel } from "./fixtures";
import { test as siteProfileTest } from "./site-profile-fixtures";
import { test as staticHtmlTest } from "./static-html-fixtures";

const test = mergeTests(
  base,
  siteProfileTest,
  staticHtmlTest,
  credentialsTest,
);

const organizationName = "Originator Profile 技術研究組合 (開発用)";

// NOTE: Playwright は Firefox の拡張機能を動かせないため、Android 版 Firefox にない API を
// Chromium から隠して確かめる
test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    if (location.protocol !== "chrome-extension:") return;
    for (const name of ["sidePanel", "windows"]) {
      Object.defineProperty(chrome, name, { value: undefined });
    }
  });
});

test("ポップアップの中のリンクは新しいタブで開き、ポップアップを閉じる", async ({
  context,
  page,
  validSiteProfile,
  credentialsMissingPage,
}) => {
  await validSiteProfile(
    { privateKey, publicKey },
    credentialsMissingPage.issuer,
    credentialsMissingPage.holder,
  );
  await page.goto(credentialsMissingPage.endpoint);
  const popup = await sidepanel(context);
  expect(
    await popup.evaluate(() => [chrome.sidePanel, chrome.windows]),
  ).toEqual([undefined, undefined]);

  const accordion = popup.getByTestId("site-header").locator("details");
  await accordion.locator("summary", { hasText: organizationName }).click();
  await accordion.getByRole("button", { name: "第三者による確認" }).click();
  const link = popup
    .getByTestId("detail")
    .getByRole("link", { name: /^公式サイト/ })
    .first();

  const closed = popup.waitForEvent("close");
  const [opened] = await Promise.all([
    context.waitForEvent("page"),
    link.click(),
  ]);
  await closed;
  await expect(opened).toHaveURL("http://localhost:8080/");
});

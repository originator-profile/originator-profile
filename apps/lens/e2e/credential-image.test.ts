import {
  mergeTests,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import privateKey from "./account-key.example.priv.json" with { type: "json" };
import publicKey from "./account-key.example.pub.json" with { type: "json" };
import { test as credentialsTest } from "./credentials-fixtures";
import { test as base, expect, sidepanel } from "./fixtures";
import { test as siteProfileTest } from "./site-profile-fixtures";
import { test as staticHtmlTest } from "./static-html-fixtures";

const logoOf = (count: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${count}" height="1"/>`;

const test = mergeTests(
  base,
  siteProfileTest,
  staticHtmlTest,
  credentialsTest,
).extend<{
  logoServer: { origin: string; served: string[] };
}>({
  /** /changing では取得するたびに異なるロゴを返す。CORS は許可しない */
  // oxlint-disable-next-line no-empty-pattern
  logoServer: async ({}, use) => {
    const served: string[] = [];
    const server = createServer(({ url }, response) => {
      const logo = logoOf(url === "/changing" ? served.length + 1 : 1);
      served.push(logo);
      response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": "image/svg+xml",
      });
      response.end(logo);
    });
    await once(server.listen(0, "localhost"), "listening");
    const { port } = server.address() as AddressInfo;
    await use({ origin: `http://localhost:${port}`, served });
    server.close();
  },
});

/** 表示している画像の中身。応答をそのまま表示していなければ undefined */
async function contentOf(image: Locator): Promise<string | undefined> {
  const [, content] =
    /^data:image\/svg\+xml;base64,(.+)$/.exec(
      (await image.getAttribute("src")) ?? "",
    ) ?? [];
  return content && Buffer.from(content, "base64").toString();
}

const digestSRI = `sha256-${createHash("sha256").update(logoOf(1)).digest("base64")}`;

/** サイドパネルを開き、画面のロゴとページ上のロゴを得る */
async function open(context: BrowserContext, page: Page, endpoint: string) {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  const logs: string[] = [];
  context.on("console", (message) => logs.push(message.text()));

  await page.goto(endpoint);
  const ext = await sidepanel(context);
  const provider = ext.getByTestId("content-card").locator("summary");
  await provider.click();
  const shown = provider.locator("img").first();
  const marker = page
    .locator('iframe[srcdoc*="content-script/iframe.js"]')
    .contentFrame()
    .getByTestId("overlay")
    .locator("img, canvas")
    .first();
  return { shown, marker, requests, logs };
}

test("一致したロゴは、照合した応答をそのまま表示し、ページからは取得しない", async ({
  context,
  page,
  missingSiteProfile: _missingSiteProfile,
  validCredentials,
  credentialsPage,
  logoServer: { origin },
}) => {
  const id = `${origin}/logo.svg`;
  await validCredentials(
    { privateKey, publicKey },
    credentialsPage.contents,
    credentialsPage.issuer,
    credentialsPage.holder,
    { id, digestSRI },
  );
  const { shown, marker, requests, logs } = await open(
    context,
    page,
    credentialsPage.endpoint,
  );

  await expect.poll(() => contentOf(shown)).toBe(logoOf(1));
  // NOTE: canvas は描き終えるまで幅が 0
  await expect(marker).toHaveJSProperty("tagName", "CANVAS");
  await expect(marker).not.toHaveJSProperty("width", 0);
  expect(requests).not.toContain(id);
  expect(logs.join("\n")).not.toContain("digestSRI verification failed");
});

test("一致しないロゴは警告し、その応答をページに渡さない", async ({
  context,
  page,
  missingSiteProfile: _missingSiteProfile,
  validCredentials,
  credentialsPage,
  logoServer: { origin, served },
}) => {
  const id = `${origin}/changing`;
  await validCredentials(
    { privateKey, publicKey },
    credentialsPage.contents,
    credentialsPage.issuer,
    credentialsPage.holder,
    { id, digestSRI },
  );
  const { shown, marker, logs } = await open(
    context,
    page,
    credentialsPage.endpoint,
  );

  await expect.poll(() => contentOf(shown)).toBeDefined();
  // NOTE: 自動検証で照合した 1 枚目とは異なる画像を表示するので、警告する
  expect(served.indexOf((await contentOf(shown)) ?? "")).toBeGreaterThan(0);
  expect(logs.join("\n")).toContain("digestSRI verification failed");
  await expect(marker).toHaveAttribute("src", id);
});

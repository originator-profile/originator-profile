import { mergeTests, type Locator } from "@playwright/test";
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
).extend<{ changingLogo: { id: string; served: string[] } }>({
  /** 取得するたびに異なるロゴ */
  // oxlint-disable-next-line no-empty-pattern
  changingLogo: async ({}, use) => {
    const served: string[] = [];
    const server = createServer((_, response) => {
      const logo = logoOf(served.length + 1);
      served.push(logo);
      response.writeHead(200, {
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
        "content-type": "image/svg+xml",
      });
      response.end(logo);
    });
    await once(server.listen(0, "localhost"), "listening");
    const { port } = server.address() as AddressInfo;
    await use({ id: `http://localhost:${port}/logo.svg`, served });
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

test("ロゴは照合した応答をそのまま表示し、ページからは取得しない", async ({
  context,
  page,
  missingSiteProfile: _missingSiteProfile,
  validCredentials,
  credentialsPage,
  changingLogo: { id, served },
}) => {
  const digest = createHash("sha256").update(logoOf(1)).digest("base64");
  await validCredentials(
    { privateKey, publicKey },
    credentialsPage.contents,
    credentialsPage.issuer,
    credentialsPage.holder,
    { id, digestSRI: `sha256-${digest}` },
  );
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  const logs: string[] = [];
  context.on("console", (message) => logs.push(message.text()));

  await page.goto(credentialsPage.endpoint);
  const ext = await sidepanel(context);
  const provider = ext.getByTestId("content-card").locator("summary");
  await provider.click();

  const shown = provider.locator("img").first();
  await expect.poll(() => contentOf(shown)).toBeDefined();
  expect(served).toContain(await contentOf(shown));
  // NOTE: 自動検証で照合した 1 枚目とは異なる画像を表示するので、警告する
  expect(served.indexOf((await contentOf(shown)) ?? "")).toBeGreaterThan(0);
  expect(logs.join("\n")).toContain("digestSRI verification failed");

  const marker = page
    .locator('iframe[srcdoc*="content-script/iframe.js"]')
    .contentFrame()
    .getByTestId("overlay")
    .locator("img")
    .first();
  await expect.poll(() => contentOf(marker)).toBeDefined();
  expect(served).toContain(await contentOf(marker));
  expect(requests).not.toContain(id);
});

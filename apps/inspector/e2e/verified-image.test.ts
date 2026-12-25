import type { WebMediaProfile } from "@originator-profile/model";
import { signJwtVc } from "@originator-profile/securing-mechanism";
import { mergeTests } from "@playwright/test";
import { addYears } from "date-fns";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import privateKey from "./account-key.example.priv.json" with { type: "json" };
import publicKey from "./account-key.example.pub.json" with { type: "json" };
import { test as credentialsTest } from "./credentials-fixtures";
import * as data from "./data";
import { test as base, expect, sidepanel } from "./fixtures";
import { test as siteProfileTest } from "./site-profile-fixtures";
import { test as staticHtmlTest } from "./static-html-fixtures";

const test = mergeTests(
  base,
  siteProfileTest,
  staticHtmlTest,
  credentialsTest,
).extend({});

const logo = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#ff0000"/></svg>`;
const digestSRI = `sha256-${createHash("sha256").update(logo).digest("base64")}`;

test("照合したロゴを、サイドパネルとオーバーレイのマーカーに表示する", async ({
  context,
  page,
  validSiteProfile,
  validCredentials,
  credentialsPage,
}) => {
  let count = 0;
  const server = createServer((_, res) => {
    count++;
    res.writeHead(200, {
      "content-type": "image/svg+xml",
      "cache-control": "no-store",
    });
    res.end(logo);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, resolve);
  });
  const { port } = server.address() as AddressInfo;

  const { contents, endpoint, issuer, holder } = credentialsPage;
  const key = { privateKey, publicKey };
  await validSiteProfile(key, issuer, "dns:site-operator.example.com");
  await validCredentials(key, contents, issuer, holder);
  const sign = (vc: Parameters<typeof signJwtVc>[0]) =>
    signJwtVc(vc, privateKey, {
      issuedAt: new Date(),
      expiredAt: addYears(new Date(), 1),
    });
  const wmp = data.generateWebMediaProfileData(issuer, holder);
  const op = {
    core: await sign(data.generateCoreProfileData(publicKey, issuer, holder)),
    media: [
      await sign({
        ...wmp,
        credentialSubject: {
          ...wmp.credentialSubject,
          logo: { id: `http://localhost:${port}/logo.svg`, digestSRI },
        },
      } satisfies WebMediaProfile as WebMediaProfile),
    ],
  };
  await page.route("http://localhost:8080/examples/ops.json", (route) =>
    route.fulfill({ json: [op] }),
  );
  // NOTE: 画像を許さないページでも、オーバーレイにロゴを出す
  await page.route(endpoint, (route) =>
    route.fulfill({
      body: contents,
      contentType: "text/html",
      headers: { "content-security-policy": "img-src 'none'" },
    }),
  );
  await page.goto(endpoint);
  await expect.poll(() => count).toBe(1);

  const ext = await sidepanel(context);
  await expect(
    ext.getByTestId("ps-json-holder").locator("img").first(),
  ).toHaveAttribute("src", /^blob:/);
  const canvas = page
    .locator('iframe[srcdoc*="content-script/iframe.js"]')
    .contentFrame()
    .locator("canvas");
  await expect(canvas).toBeVisible();
  const pixel = await canvas.evaluate((element: HTMLCanvasElement) => [
    ...(element.getContext("2d")?.getImageData(40, 40, 1, 1).data ?? []),
  ]);
  expect(pixel).toEqual([255, 0, 0, 255]);
  // NOTE: 検証で 1 回、表示で 1 回。表示する場所の数だけ取得しない
  expect(count).toBe(2);
  server.close();
});

import type { SiteProfile, WebMediaProfile } from "@originator-profile/model";
import { signJwtVc } from "@originator-profile/securing-mechanism";
import { mergeTests, type Page } from "@playwright/test";
import { addYears } from "date-fns";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import privateKey from "./account-key.example.priv.json" with { type: "json" };
import publicKey from "./account-key.example.pub.json" with { type: "json" };
import * as data from "./data";
import { test as base, expect, sidepanel } from "./fixtures";
import { test as staticHtmlTest } from "./static-html-fixtures";

const svg = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="${color}"/></svg>`;
const original = svg("#ff0000");
const digestSRI = `sha256-${createHash("sha256").update(original).digest("base64")}`;

type LogoServer = {
  url: string;
  /** 受け取ったリクエストの数 */
  count: () => number;
  /** 以後の応答を変える */
  respond: (response: { status?: number; body?: string }) => void;
};

const test = mergeTests(base, staticHtmlTest).extend<{
  logoServer: LogoServer;
}>({
  // NOTE: Service Worker からの取得は page.route で扱えないため、サーバーを立てる
  // eslint-disable-next-line no-empty-pattern
  logoServer: async ({}, use) => {
    let count = 0;
    let current = { status: 200, body: original };
    const server = createServer((_, res) => {
      count++;
      // NOTE: CORS のヘッダーを付けない。拡張機能のページは host_permissions で取得できる
      res.writeHead(current.status, {
        "content-type": "image/svg+xml",
        "cache-control": "no-store",
      });
      res.end(current.body);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, resolve);
    });
    await use({
      url: `http://localhost:${(server.address() as AddressInfo).port}/logo.svg`,
      count: () => count,
      respond: (response) => {
        current = { ...current, ...response };
      },
    });
    server.close();
  },
});

/** ロゴを持つ組織が運営するサイトを開き、Service Worker での検証が終わるのを待つ */
async function visit(
  page: Page,
  site: { endpoint: string; contents: string; issuer: string; holder: string },
  logo: LogoServer,
) {
  const { issuer, holder } = site;
  const sign = (vc: Parameters<typeof signJwtVc>[0]) =>
    signJwtVc(vc, privateKey, {
      issuedAt: new Date(),
      expiredAt: addYears(new Date(), 1),
    });
  const wmp = data.generateWebMediaProfileData(issuer, holder);
  const sp: SiteProfile = {
    originators: [
      {
        core: await sign(
          data.generateCoreProfileData(publicKey, issuer, holder),
        ),
        annotations: [await sign(data.generateCertificateData(issuer, holder))],
        media: [
          await sign({
            ...wmp,
            credentialSubject: {
              ...wmp.credentialSubject,
              logo: { id: logo.url, digestSRI },
            },
          } satisfies WebMediaProfile as WebMediaProfile),
        ],
      },
    ],
    sites: [await sign(data.generateWebsiteProfileData(holder))],
  };
  await page.route("http://localhost:8080/.well-known/sp.json", (route) =>
    route.fulfill({ json: sp }),
  );
  // NOTE: 画像と通信の宛先を許さないページでも、オーバーレイにロゴを出す
  await page.route(site.endpoint, (route) =>
    route.fulfill({
      body: site.contents,
      contentType: "text/html",
      headers: {
        "content-security-policy": "img-src 'none'; connect-src 'none'",
      },
    }),
  );
  await page.goto(site.endpoint);
  await expect.poll(logo.count).toBe(1);
}

const naturalWidth = (img: HTMLImageElement) => img.naturalWidth;

test("照合した画像を表示し、サイドパネルとオーバーレイで取得し直さない", async ({
  context,
  page,
  credentialsMissingPage,
  logoServer,
}) => {
  await visit(page, credentialsMissingPage, logoServer);
  const ext = await sidepanel(context);
  const summary = ext.getByTestId("site-header").locator("summary");
  const image = summary.locator("img").first();
  await expect(image).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => image.evaluate(naturalWidth)).toBe(80);
  expect(logoServer.count()).toBe(2);

  // NOTE: 以後に差し替えられても、照合した画像を表示する
  logoServer.respond({ body: svg("#0000ff") });
  await summary.click();
  const canvas = page
    .locator('iframe[srcdoc*="content-script/iframe.js"]')
    .contentFrame()
    .locator("canvas");
  await expect(canvas).toBeVisible();
  const pixel = await canvas.evaluate((element: HTMLCanvasElement) => [
    ...(element.getContext("2d")?.getImageData(40, 40, 1, 1).data ?? []),
  ]);
  expect(pixel).toEqual([255, 0, 0, 255]);

  await ext.getByRole("button", { name: "第三者による確認" }).click();
  const detailImage = ext.getByTestId("detail").locator("header img").first();
  await expect(detailImage).toHaveAttribute("src", /^blob:/);
  expect(logoServer.count()).toBe(2);
});

test("検証の後に差し替えられた画像は、表示するときに警告する", async ({
  context,
  page,
  credentialsMissingPage,
  logoServer,
}) => {
  await visit(page, credentialsMissingPage, logoServer);
  logoServer.respond({ body: svg("#0000ff") });
  const warnings: string[] = [];
  context.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  const ext = await sidepanel(context);
  // NOTE: 後方互換のため、警告にとどめて表示する
  await expect(
    ext.getByTestId("site-header").locator("summary img").first(),
  ).toHaveAttribute("src", /^blob:/);
  expect(warnings).toContainEqual(
    expect.stringContaining("digestSRI verification failed"),
  );
});

test("画像を取得できなければ、代わりの画像を表示する", async ({
  context,
  page,
  credentialsMissingPage,
  logoServer,
}) => {
  await visit(page, credentialsMissingPage, logoServer);
  logoServer.respond({ status: 404 });
  const ext = await sidepanel(context);
  const image = ext.getByTestId("site-header").locator("summary img").first();
  await expect(image).toHaveAttribute("src", /^data:image\/png/);
  await expect.poll(() => image.evaluate(naturalWidth)).toBeGreaterThan(0);
});

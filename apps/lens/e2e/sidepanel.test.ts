import { mergeTests, type Route } from "@playwright/test";
import { subDays } from "date-fns";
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
).extend({});

const siteName = "SiteProfileの取得検証";
const organizationName = "Originator Profile 技術研究組合 (開発用)";

test("Site Profile だけがあれば運営者と、コンテンツの提供者を確認できないことを示す", async ({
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
  const ext = await sidepanel(context);

  const header = ext.getByTestId("site-header");
  await expect(header.getByRole("heading", { name: siteName })).toBeVisible();
  await expect(header.getByText("サイト運営者", { exact: true })).toBeVisible();
  expect(await ext.evaluate(() => document.documentElement.lang)).toBe("ja");
  await expect(
    header.locator("summary", { hasText: organizationName }),
  ).toBeVisible();
  await expect(ext.getByRole("heading", { name: "コンテンツ" })).toBeVisible();
  await expect(ext.getByText("提供者の情報を確認できません")).toBeVisible();
});

test("Site Profile を取得している文書が応答する前に入れ替わっても、入れ替わった文書で運営者を示す", async ({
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
  // 最初の文書からの取得だけを、文書が入れ替わるまで止める
  const spUrl = "http://localhost:8080/.well-known/sp.json";
  const { promise: replaced, resolve: replace } = Promise.withResolvers<void>();
  let holding = false;
  await page.route(spUrl, async (route) => {
    if (holding) return route.fallback();
    holding = true;
    await replaced;
    await route.fallback().catch(() => {});
  });
  const requested = page.waitForRequest(spUrl);
  await page.goto(credentialsMissingPage.endpoint);
  await requested;
  await page.goto(credentialsMissingPage.endpoint);
  replace();
  const ext = await sidepanel(context);

  const header = ext.getByTestId("site-header");
  await expect(header.getByRole("heading", { name: siteName })).toBeVisible();
  await expect(
    header.locator("summary", { hasText: organizationName }),
  ).toBeVisible();
});

test("同じオリジンの別のウィンドウでも Site Profile を取得できなかったとき、先のタブで運営者を確認できないことを示し続ける", async ({
  context,
  page,
  credentialsMissingPage,
}) => {
  const { endpoint, contents } = credentialsMissingPage;
  await context.route("http://localhost:8080/.well-known/sp.json", (route) =>
    route.abort(),
  );
  await context.route(endpoint, (route) =>
    route.fulfill({ body: contents, contentType: "text/html" }),
  );
  await page.goto(endpoint);
  const ext = await sidepanel(context);
  const header = ext.getByTestId("site-header");
  await expect(header).toHaveText("サイト運営者の情報を確認できません");

  // サイドパネルが追いかけないよう、別のウィンドウで開く
  const popup = page.waitForEvent("popup");
  await page.evaluate((url) => window.open(url, "_blank", "popup"), endpoint);
  await (await popup).waitForLoadState();
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  await expect
    .poll(() =>
      worker.evaluate(async () =>
        Object.entries(await chrome.storage.session.get(null)).filter(
          ([key, value]) =>
            key.startsWith("verification:document:") &&
            (value as { state: string }).state === "settled",
        ),
      ),
    )
    .toHaveLength(2);

  await expect(ext.getByTestId("sidepanel")).toBeVisible();
  await expect(header).toHaveText("サイト運営者の情報を確認できません");
});

test("Site Profile を取得できなかったタブも、同じオリジンの別のウィンドウで取得できたら、提供者を示す", async ({
  context,
  page,
  siteProfileWithOriginators,
  validCas,
  missingOps: _,
  credentialsPage,
}) => {
  const publisher = "dns:publisher.example.com";
  await siteProfileWithOriginators(
    { privateKey, publicKey },
    credentialsPage.issuer,
    credentialsPage.holder,
    [{ holder: publisher }],
  );
  await validCas({ privateKey }, credentialsPage.contents, publisher);
  // 最初のタブからの最初の取得だけを失敗させる
  const spUrl = "http://localhost:8080/.well-known/sp.json";
  let failed = false;
  await page.route(spUrl, (route) => {
    if (failed) return route.fallback();
    failed = true;
    return route.abort();
  });
  await page.goto(credentialsPage.endpoint);
  const ext = await sidepanel(context);
  await expect(ext.getByText("提供者の情報を確認できません")).toBeVisible();

  // ページ単位のルートは別のウィンドウに届かないため、応答をコンテキストに移す
  const casUrl = "http://localhost:8080/examples/cas.json";
  const bodyOf = (url: string) =>
    page.evaluate((u) => fetch(u).then((r) => r.text()), url);
  const json = (body: string) => (route: Route) =>
    route.fulfill({ body, contentType: "application/json" });
  await context.route(spUrl, json(await bodyOf(spUrl)));
  await context.route(casUrl, json(await bodyOf(casUrl)));
  await context.route("http://localhost:8080/examples/ops.json", (route) =>
    route.fulfill({ status: 404 }),
  );
  await context.route(credentialsPage.endpoint, (route) =>
    route.fulfill({ body: credentialsPage.contents, contentType: "text/html" }),
  );
  // サイドパネルが追いかけないよう、別のウィンドウで開く
  const popup = page.waitForEvent("popup");
  await page.evaluate(
    (url) => window.open(url, "_blank", "popup"),
    credentialsPage.endpoint,
  );
  await (await popup).waitForLoadState();

  await expect(
    ext
      .getByTestId("content-card")
      .locator("summary", { hasText: organizationName }),
  ).toBeVisible();
});

test("運営者がメインのコンテンツの提供者と同じなら、サイト名と提供者を示す", async ({
  context,
  page,
  validSiteProfile,
  validCredentials,
  credentialsPage,
}) => {
  await validSiteProfile(
    { privateKey, publicKey },
    credentialsPage.issuer,
    credentialsPage.holder,
  );
  await validCredentials(
    { privateKey, publicKey },
    credentialsPage.contents,
    credentialsPage.issuer,
    credentialsPage.holder,
  );
  await page.goto(credentialsPage.endpoint);
  const ext = await sidepanel(context);

  const header = ext.getByTestId("site-header");
  await expect(header.getByRole("heading", { name: siteName })).toBeVisible();
  await expect(header.locator("details")).toHaveCount(0);

  const card = ext.getByTestId("content-card");
  await expect(
    card.getByRole("heading", { name: "<Webページのタイトル>" }),
  ).toBeVisible();
  await expect(card.getByText("提供者", { exact: true })).toBeVisible();
  await expect(
    card.locator("summary", { hasText: organizationName }),
  ).toBeVisible();
});

test("提示と関係のない発信者の Core Profile が期限切れでも、運営者とコンテンツを示す", async ({
  context,
  page,
  siteProfileWithOriginators,
  validCredentials,
  credentialsPage,
}) => {
  await siteProfileWithOriginators(
    { privateKey, publicKey },
    credentialsPage.issuer,
    credentialsPage.holder,
    [{ holder: "dns:stale.example.com", expiredAt: subDays(new Date(), 1) }],
  );
  await validCredentials(
    { privateKey, publicKey },
    credentialsPage.contents,
    credentialsPage.issuer,
    credentialsPage.holder,
  );
  await page.goto(credentialsPage.endpoint);
  const ext = await sidepanel(context);

  const header = ext.getByTestId("site-header");
  await expect(header.getByRole("heading", { name: siteName })).toBeVisible();
  const card = ext.getByTestId("content-card");
  await expect(
    card.getByRole("heading", { name: "<Webページのタイトル>" }),
  ).toBeVisible();
  await expect(
    card.locator("summary", { hasText: organizationName }),
  ).toBeVisible();
});

test("提供者の OP が Site Profile にしかなくても、提供者を示す", async ({
  context,
  page,
  siteProfileWithOriginators,
  validCas,
  missingOps: _,
  credentialsPage,
}) => {
  const publisher = "dns:publisher.example.com";
  await siteProfileWithOriginators(
    { privateKey, publicKey },
    credentialsPage.issuer,
    credentialsPage.holder,
    [{ holder: publisher }],
  );
  await validCas({ privateKey }, credentialsPage.contents, publisher);
  await page.goto(credentialsPage.endpoint);
  const ext = await sidepanel(context);

  const header = ext.getByTestId("site-header");
  await expect(header.getByRole("heading", { name: siteName })).toBeVisible();
  // 提供者と異なる運営者も示す
  await expect(
    header.locator("summary", { hasText: organizationName }),
  ).toBeVisible();
  const card = ext.getByTestId("content-card");
  await expect(
    card.getByRole("heading", { name: "<Webページのタイトル>" }),
  ).toBeVisible();
  await expect(
    card.locator("summary", { hasText: organizationName }),
  ).toBeVisible();
});

test("Website Profile はユーザーの言語のものを示す", async ({
  context,
  page,
  multiLocaleSiteProfile,
  credentialsMissingPage,
}) => {
  await multiLocaleSiteProfile(
    { privateKey, publicKey },
    credentialsMissingPage.issuer,
    credentialsMissingPage.holder,
  );
  await page.goto(credentialsMissingPage.endpoint);
  const ext = await sidepanel(context);

  await expect(
    ext.getByTestId("site-header").getByRole("heading", { name: siteName }),
  ).toBeVisible();
});

test("Site Profile が無ければ運営者を確認できないことを示す", async ({
  context,
  page,
  missingSiteProfile: _,
  validCredentials,
  credentialsPage,
}) => {
  await validCredentials(
    { privateKey, publicKey },
    credentialsPage.contents,
    credentialsPage.issuer,
    credentialsPage.holder,
  );
  await page.goto(credentialsPage.endpoint);
  const ext = await sidepanel(context);

  await expect(ext.getByTestId("site-header")).toHaveText(
    "サイト運営者の情報を確認できません",
  );
  await expect(ext.getByTestId("content-card")).toHaveCount(1);
});

test("Site Profile の検証に失敗すれば、置いていないときと同じく運営者を確認できないことを示す", async ({
  context,
  page,
  evilSiteProfile,
  credentialsMissingPage,
}) => {
  await evilSiteProfile(
    { publicKey },
    credentialsMissingPage.issuer,
    credentialsMissingPage.holder,
  );
  await page.goto(credentialsMissingPage.endpoint);
  const ext = await sidepanel(context);

  await expect(ext.getByTestId("site-header")).toHaveText(
    "サイト運営者の情報を確認できません",
  );
  await expect(ext.getByText("提供者の情報を確認できません")).toBeVisible();
});

test("提供者のアコーディオンは同時に 1 つしか開かない", async ({
  context,
  page,
  validSiteProfile,
  validCredentials,
  credentialsPage,
}) => {
  // NOTE: 運営者と提供者を別の組織にして、アコーディオンを 2 つ出す
  await validSiteProfile(
    { privateKey, publicKey },
    credentialsPage.issuer,
    "dns:site-operator.example.com",
  );
  await validCredentials(
    { privateKey, publicKey },
    credentialsPage.contents,
    credentialsPage.issuer,
    credentialsPage.holder,
  );
  await page.goto(credentialsPage.endpoint);
  const ext = await sidepanel(context);

  const operator = ext.getByTestId("site-header").locator("details");
  const provider = ext.getByTestId("content-card").locator("details");

  await operator.locator("summary").click();
  await expect(operator).toHaveAttribute("open");
  await expect(ext.getByRole("link", { name: "公式サイト" })).toBeVisible();

  await provider.locator("summary").click();
  await expect(provider).toHaveAttribute("open");
  await expect(operator).not.toHaveAttribute("open");
  await expect(ext.locator("details[open]")).toHaveCount(1);

  await provider.locator("summary").click();
  await expect(ext.locator("details[open]")).toHaveCount(0);
});

test("提供者の国を国旗と国名で、法人登記と業界団体所属証とともに示す", async ({
  context,
  page,
}) => {
  await page.goto("http://localhost:8080/examples/iframe");
  const ext = await sidepanel(context);

  const summary = ext.getByTestId("content-card").first().locator("summary");
  // NOTE: 閉じている間は、役割と国も summary の名前で伝える
  await expect(summary).toHaveAccessibleName(/^提供者：.+日本$/);
  await summary.click();
  const country = ext.locator("details[open] p", { hasText: "日本" });
  await expect(country).toBeVisible();
  // NOTE: 国旗は拡張機能に同梱したファイルを読み込む
  await expect
    .poll(() =>
      country
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);

  const accordion = ext.locator("details[open]");
  await expect(
    accordion.getByRole("link", { name: /^法人登記/ }),
  ).toHaveAttribute(
    "href",
    "https://www.houjin-bangou.nta.go.jp/henkorireki-johoto.html?selHouzinNo=0000000000000",
  );
  await expect(accordion.getByText("架空業界団体 会員資格")).toBeVisible();
});

import { mergeTests, type BrowserContext } from "@playwright/test";
import privateKey from "./account-key.example.priv.json" with { type: "json" };
import publicKey from "./account-key.example.pub.json" with { type: "json" };
import { test as credentialsTest } from "./credentials-fixtures";
import { test as base, expect } from "./fixtures";
import { test as siteProfileTest } from "./site-profile-fixtures";
import { test as staticHtmlTest } from "./static-html-fixtures";

const test = mergeTests(
  base,
  siteProfileTest,
  staticHtmlTest,
  credentialsTest,
).extend({});

/** Service Worker を起動させてから得る */
async function backgroundWorkerOf(context: BrowserContext) {
  const [worker] = context.serviceWorkers();
  return worker ?? context.waitForEvent("serviceworker");
}

/** アクティブなタブのランチャーアイコンのツールチップ */
async function launcherTitleOf(context: BrowserContext) {
  const worker = await backgroundWorkerOf(context);
  return worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true });
    return tab?.id === undefined
      ? ""
      : chrome.action.getTitle({ tabId: tab.id });
  });
}

/**
 * Service Worker がランチャーアイコンに設定する画像を記録し始める
 *
 * NOTE: アイコンを読み出す API が無いため、設定する呼び出しを記録する
 * @returns それまでに記録した画像 (48px のパス) を得る関数
 */
async function recordLauncherIcons(context: BrowserContext) {
  const worker = await backgroundWorkerOf(context);
  await worker.evaluate(() => {
    const scope = globalThis as { launcherIcons?: string[] };
    const icons: string[] = [];
    scope.launcherIcons = icons;
    const setIcon = chrome.action.setIcon.bind(chrome.action);
    chrome.action.setIcon = (details: chrome.action.TabIconDetails) => {
      icons.push(String((details.path as Record<number, string>)[48]));
      return setIcon(details);
    };
  });
  return () =>
    worker.evaluate(
      () => (globalThis as { launcherIcons?: string[] }).launcherIcons ?? [],
    );
}

/**
 * Service Worker がランチャーアイコンに設定するツールチップを記録し始める
 * @returns それまでに記録したツールチップを得る関数
 */
async function recordLauncherTitles(context: BrowserContext) {
  const worker = await backgroundWorkerOf(context);
  await worker.evaluate(() => {
    const scope = globalThis as { launcherTitles?: string[] };
    const titles: string[] = [];
    scope.launcherTitles = titles;
    const setTitle = chrome.action.setTitle.bind(chrome.action);
    chrome.action.setTitle = (details: chrome.action.TitleDetails) => {
      titles.push(details.title);
      return setTitle(details);
    };
  });
  return () =>
    worker.evaluate(
      () => (globalThis as { launcherTitles?: string[] }).launcherTitles ?? [],
    );
}

test("Site Profile とメインのコンテンツを確認できれば、両方を確認できることを示す", async ({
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

  await expect
    .poll(() => launcherTitleOf(context))
    .toBe("サイト運営者と提供者の情報を確認できます");
});

test("検証が走らないページに移ったら、前のページのアイコンを設定し直さない", async ({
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
  await expect
    .poll(() => launcherTitleOf(context))
    .toBe("サイト運営者と提供者の情報を確認できます");
  const launcherIcons = await recordLauncherIcons(context);

  // content script の動かないページ。ブラウザが戻した既定のアイコン (レベル1) が残る
  await page.goto("chrome://version");
  // NOTE: 設定しないことを確かめるため、時間を置いてから記録を見る
  await page.waitForTimeout(500);

  expect(await launcherIcons()).toEqual([]);
});

test("検証が確定するまではツールチップを設定しない", async ({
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
  const title = "サイト運営者と提供者の情報を確認できます";
  await expect.poll(() => launcherTitleOf(context)).toBe(title);
  const launcherTitles = await recordLauncherTitles(context);

  // NOTE: 遷移した後の既定のツールチップは、ブラウザが戻す
  await page.reload();
  await expect.poll(() => launcherTitleOf(context)).toBe(title);
  await page.waitForTimeout(500);

  expect(new Set(await launcherTitles())).toEqual(new Set([title]));
});

test("メインのコンテンツだけを確認できれば、サイト運営者を確認できないことを示す", async ({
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

  await expect
    .poll(() => launcherTitleOf(context))
    .toBe("提供者の情報を確認できます。サイト運営者の情報は確認できません");
});

test("Site Profile が無効なら、コンテンツが有効でも確認できない情報があることを示す", async ({
  context,
  page,
  invalidSiteProfile: _,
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

  await expect
    .poll(() => launcherTitleOf(context))
    .toBe("確認できない情報があります");
});

test("Site Profile を取得できなければ、コンテンツが有効でも確認できない情報があることを示す", async ({
  context,
  page,
  unavailableSiteProfile: _,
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

  await expect
    .poll(() => launcherTitleOf(context))
    .toBe("確認できない情報があります");
});

test("Site Profile が 10 秒たっても確定しなければ、確認できない情報があることを示す", async ({
  context,
  page,
  hangingSiteProfile: _,
  validCredentials,
  credentialsPage,
}) => {
  test.setTimeout(30_000);
  await validCredentials(
    { privateKey, publicKey },
    credentialsPage.contents,
    credentialsPage.issuer,
    credentialsPage.holder,
  );
  await page.goto(credentialsPage.endpoint);

  await expect
    .poll(() => launcherTitleOf(context), { timeout: 15_000 })
    .toBe("確認できない情報があります");
});

test("Site Profile も CA も無ければ、どちらも確認できないことを示す", async ({
  context,
  page,
  missingSiteProfile: _site,
  missingCredentials: _credentials,
  credentialsPage,
}) => {
  await page.goto(credentialsPage.endpoint);

  await expect
    .poll(() => launcherTitleOf(context))
    .toBe("サイト運営者と提供者の情報を確認できません");
});

/** トップレベル文書に CA が無く、CA を載せた iframe が 17 あるページ */
const iframePage = "http://localhost:8080/examples/iframe";

test("iframe のコンテンツだけを確認できれば、一部の提供者の情報を確認できることを示す", async ({
  context,
  page,
  missingSiteProfile: _,
}) => {
  await page.goto(iframePage);

  await expect
    .poll(() => launcherTitleOf(context))
    .toBe(
      "一部の提供者の情報を確認できます。サイト運営者の情報は確認できません",
    );
});

test("iframe の 1 つでも検証に失敗すれば、ほかを確認できても確認できない情報があることを示す", async ({
  context,
  page,
  missingSiteProfile: _,
}) => {
  // NOTE: 1 つの iframe だけ、CA の対象の文言を書き換えて完全性の検証を失敗させる
  let tampered = false;
  await page.route(
    "http://localhost:8080/examples/cas-2.html",
    async (route) => {
      if (tampered) return route.fallback();
      tampered = true;
      const response = await route.fetch();
      const body = (await response.text()).replace(
        "OPSとCASの外部リンクがあるWebページ",
        "書き換えた文言",
      );
      await route.fulfill({ response, body });
    },
  );
  await page.goto(iframePage);

  await expect
    .poll(() => launcherTitleOf(context))
    .toBe("確認できない情報があります");
});

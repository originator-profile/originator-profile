import { test as base, expect } from "./fixtures";

const test = base.extend({});

const VERIFY_LINK_PAGE = "http://localhost:8080/examples/verify-link.html";
const HOME_PAGE = "http://localhost:8080/";

// i18n: ボタン・タイトルは日本語/英語どちらの可能性もある
const GO_BACK_TEXT = /Go back to previous page|前のページに戻る/;
const CLOSE_TAB_TEXT = /Close this tab|このタブを閉じる/;
const PROCEED_TEXT = /Proceed anyway|このままアクセスする/;
const WARNING_TITLE =
  /Unable to verify site identity|サイトの身元を確認できません/;
const DESTINATION_LABEL = /Destination:|遷移先:/;

// dns:localhost の Web Media Profile の組織名 (ja-JP / en どちらの版も同じ)
const ORG_NAME = "Example OP Holder";
const INTENDED_SITE = new RegExp(
  `intended to open ${ORG_NAME}'s site|${ORG_NAME}のサイトを開くことを意図した`,
);
const CLICKED_AD = new RegExp(
  `You clicked ${ORG_NAME}'s ad|${ORG_NAME}の広告をクリックしました`,
);

/**
 * Warning ページが表示されるまで待機する
 */
async function waitForWarningPage(
  page: import("@playwright/test").Page,
  timeoutMs: number = 10_000,
) {
  await page.waitForURL((url) => url.hash.includes("#/warning"), {
    timeout: timeoutMs,
  });
}

/**
 * Service Worker の起動を待つ
 */
async function ensureServiceWorker(
  context: import("@playwright/test").BrowserContext,
  page: import("@playwright/test").Page,
) {
  if (context.serviceWorkers().length === 0) {
    await context.waitForEvent("serviceworker");
  }
  await page.waitForTimeout(1000);
}

test.describe("リンク検証", () => {
  test("同一タブ: Go back で広告クリック元ページに戻る", async ({
    context,
    page,
  }) => {
    // 1. home → verify-link へ遷移（履歴を2ページ作る）
    await page.goto(HOME_PAGE);
    await page.goto(VERIFY_LINK_PAGE);
    await ensureServiceWorker(context, page);

    // 2. iframe[2]「外部サイトへのリンク (OPID不一致)」のリンクをクリック
    const frame = page.frameLocator("iframe >> nth=2");
    await frame.locator("a").first().click();

    // 3. Warning ページが表示される
    await waitForWarningPage(page);

    // 4. "Go back" ボタンが表示されている
    const goBackButton = page.getByRole("button", { name: GO_BACK_TEXT });
    await expect(goBackButton).toBeVisible({ timeout: 5000 });

    // 5. Go Back をクリック
    await goBackButton.click();

    // 6. verify-link.html に戻る（home ではなく1つ前のページ）
    await page.waitForURL(
      (url) => url.href.includes("/examples/verify-link.html"),
      { timeout: 5000 },
    );
    expect(page.url()).toContain("/examples/verify-link.html");
  });

  test("新規タブ (window.open): Close Tab ボタンが表示される", async ({
    context,
    page,
  }) => {
    await page.goto(VERIFY_LINK_PAGE);
    await ensureServiceWorker(context, page);

    // iframe[3]「外部サイトへのリンク (OPID不一致) (window.open)」をクリック → 新規タブ
    const [newPage] = await Promise.all([
      context.waitForEvent("page"),
      page.frameLocator("iframe >> nth=3").locator("a").first().click(),
    ]);

    await waitForWarningPage(newPage);

    // "Close this tab" が表示されている
    const closeTabButton = newPage.getByRole("button", {
      name: CLOSE_TAB_TEXT,
    });
    await expect(closeTabButton).toBeVisible({ timeout: 5000 });

    // "Go back" は表示されていない
    const goBackButton = newPage.getByRole("button", { name: GO_BACK_TEXT });
    await expect(goBackButton).not.toBeVisible();
  });

  test("正常なケース: OPID一致時に Warning が表示されず正常遷移する", async ({
    context,
    page,
  }) => {
    await page.goto(VERIFY_LINK_PAGE);
    await ensureServiceWorker(context, page);

    // iframe[0]「正常なケース」のリンクをクリック（target="_top"で同タブ遷移）
    const frame = page.frameLocator("iframe >> nth=0");
    await frame.locator("a").first().click();

    // valid-dest.html に遷移する（Warning ではない）
    await page.waitForURL(
      (url) => url.href.includes("/examples/valid-dest.html"),
      { timeout: 10_000 },
    );
    expect(page.url()).toContain("/examples/valid-dest.html");

    // Warning ページのハッシュが含まれていないことを確認
    expect(page.url()).not.toContain("#/warning");
  });

  test("Warning → Proceed anyway で遷移先に進む", async ({ context, page }) => {
    await page.goto(VERIFY_LINK_PAGE);
    await ensureServiceWorker(context, page);

    // iframe[2]「外部サイトへのリンク (OPID不一致)」をクリック → Warning 表示
    const frame = page.frameLocator("iframe >> nth=2");
    await frame.locator("a").first().click();
    await waitForWarningPage(page);

    // "Proceed anyway" ボタンが表示され、有効になっていることを確認
    const proceedButton = page.getByRole("button", { name: PROCEED_TEXT });
    await expect(proceedButton).toBeVisible({ timeout: 5000 });
    await expect(proceedButton).toBeEnabled();

    // Proceed をクリック → 遷移先（example.com）へ進む
    await proceedButton.click();
    await page.waitForURL((url) => url.hostname === "example.com", {
      timeout: 10_000,
    });
  });

  test("Warning ページに正しい情報が表示される", async ({ context, page }) => {
    await page.goto(VERIFY_LINK_PAGE);
    await ensureServiceWorker(context, page);

    // iframe[2]「外部サイトへのリンク (OPID不一致)」をクリック → Warning 表示
    const frame = page.frameLocator("iframe >> nth=2");
    await frame.locator("a").first().click();
    await waitForWarningPage(page);

    // 1. タイトルが表示されている
    await expect(page.getByText(WARNING_TITLE)).toBeVisible({ timeout: 5000 });

    // 2. 遷移先URL (https://example.com) が表示されている
    await expect(page.getByText("https://example.com")).toBeVisible();

    // 3. 遷移先ラベルが表示されている
    await expect(page.getByText(DESTINATION_LABEL)).toBeVisible();

    // 4. Go Back / Proceed ボタンが両方表示されている
    await expect(
      page.getByRole("button", { name: GO_BACK_TEXT }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: PROCEED_TEXT }),
    ).toBeVisible();
  });

  test("Warning ページに広告元と遷移先想定の組織名が表示される", async ({
    context,
    page,
  }) => {
    await page.goto(VERIFY_LINK_PAGE);
    await ensureServiceWorker(context, page);

    // iframe[2]「外部サイトへのリンク (OPID不一致)」をクリック → Warning 表示
    const frame = page.frameLocator("iframe >> nth=2");
    await frame.locator("a").first().click();
    await waitForWarningPage(page);
    await expect(page.getByText(WARNING_TITLE)).toBeVisible({ timeout: 5000 });

    // 広告 CA の issuer と targetopid がどちらも dns:localhost のため、
    // 広告元・遷移先想定ともに同じ OP の WMP から解決される
    const description = page.locator("p").filter({ hasText: ORG_NAME });
    await expect(description).toHaveCount(1);
    await expect(description).toContainText(INTENDED_SITE);
    await expect(description).toContainText(CLICKED_AD);
  });

  test("異常なケース (OPID不一致): Warning が表示される", async ({
    context,
    page,
  }) => {
    await page.goto(VERIFY_LINK_PAGE);
    await ensureServiceWorker(context, page);

    // iframe[4]「異常なケース」(dns:invalid.example.com) のリンクをクリック
    const frame = page.frameLocator("iframe >> nth=4");
    await frame.locator("a").first().click();

    // Warning ページが表示される
    await waitForWarningPage(page);

    // タイトルが表示されている
    await expect(page.getByText(WARNING_TITLE)).toBeVisible({ timeout: 5000 });

    // Go Back / Proceed ボタンが両方表示されている
    await expect(
      page.getByRole("button", { name: GO_BACK_TEXT }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: PROCEED_TEXT }),
    ).toBeVisible();
  });
});

test.describe("リンクが新規タブを開くかの判定 (#517)", () => {
  type Locator = import("@playwright/test").Locator;
  type Page = import("@playwright/test").Page;

  /** iframe 内の広告リンクを書き換える */
  const rewriteAdLink = async (
    page: Page,
    nth: number,
    attributes: Record<string, string>,
  ) => {
    const link = page.frameLocator(`iframe >> nth=${nth}`).locator("a").first();
    await link.evaluate((a, attrs) => {
      for (const name of ["href", "target", "onclick"]) a.removeAttribute(name);
      for (const [name, value] of Object.entries(attrs)) {
        a.setAttribute(name, value);
      }
    }, attributes);
    return link;
  };

  const isWarning = (page: Page) => page.url().includes("#/warning");

  test.beforeEach(async ({ context, page }) => {
    await page.goto(VERIFY_LINK_PAGE);
    await ensureServiceWorker(context, page);
  });

  const DESTINATION = "https://example.com/";
  const openByScript = `window.open('${DESTINATION}', '_blank')`;

  const cases: [name: string, attributes: Record<string, string>][] = [
    ['target="_blank"', { href: DESTINATION, target: "_blank" }],
    [
      'target="_blank" rel="noopener"',
      { href: DESTINATION, target: "_blank", rel: "noopener noreferrer" },
    ],
    ['href="#" + window.open', { href: "#", onclick: openByScript }],
    [
      "preventDefault + window.open",
      {
        href: DESTINATION,
        target: "_top",
        onclick: `event.preventDefault(); ${openByScript}`,
      },
    ],
    ["href なし + window.open", { onclick: openByScript }],
    [
      "window.open した後に location を設定",
      {
        href: "#",
        onclick: `event.preventDefault(); const w = window.open(''); w.location = '${DESTINATION}'`,
      },
    ],
  ];

  for (const [name, attributes] of cases) {
    test(`新規タブに Warning が表示される: ${name}`, async ({
      context,
      page,
    }) => {
      const link = await rewriteAdLink(page, 2, attributes);
      const [newPage] = await Promise.all([
        context.waitForEvent("page"),
        link.click(),
      ]);

      await waitForWarningPage(newPage);
      await expect(
        newPage.getByRole("button", { name: CLOSE_TAB_TEXT }),
      ).toBeVisible({ timeout: 5000 });
      expect(page.url()).toContain("/examples/verify-link.html");
    });
  }

  test("新規タブを開きながら元タブも遷移すると、元タブにも Warning が表示される", async ({
    context,
    page,
  }) => {
    const link = await rewriteAdLink(page, 2, {
      href: DESTINATION,
      target: "_top",
      onclick: "window.open('about:blank')",
    });
    await Promise.all([context.waitForEvent("page"), link.click()]);
    await waitForWarningPage(page);
  });

  test.describe("元タブが広告と無関係なページを読み込んでいる途中 (#686)", () => {
    const UNRELATED = "http://localhost:8080/examples/mismatch-dest.html";

    /** 読み込みの遅いリンクを押し、読み込んでいる途中で広告をクリックする */
    const clickAdWhileLoading = async (page: Page, ad: Locator) => {
      await ad.scrollIntoViewIfNeeded();
      const box = await ad.boundingBox();
      if (!box) throw new Error("広告のリンクが表示されているはず");
      const requested = page.waitForRequest(UNRELATED);
      await page.route(UNRELATED, async (route) => {
        await new Promise((resolve) => {
          setTimeout(resolve, 3_000);
        });
        // NOTE: 別の遷移で取り消された要求には応答できない
        await route.continue().catch(() => {});
      });
      await page.evaluate((url) => {
        const a = document.createElement("a");
        a.href = url;
        document.body.append(a);
        a.click();
      }, UNRELATED);
      await requested;
      // NOTE: locator.click() は、ページの遷移が終わるまでクリックしない
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };

    test("新規タブで開く広告をクリックしても、元タブに Warning が表示されない", async ({
      context,
      page,
    }) => {
      const link = await rewriteAdLink(page, 4, {
        href: DESTINATION,
        target: "_blank",
      });
      const [newPage] = await Promise.all([
        context.waitForEvent("page"),
        clickAdWhileLoading(page, link),
      ]);
      await waitForWarningPage(newPage);
      await page.waitForURL(UNRELATED);
      // 遅れて Warning が表示されないことを確かめる
      await page.waitForTimeout(3000);
      expect(page.url()).toBe(UNRELATED);
    });

    test("元タブも遷移する広告をクリックすると、元タブにも Warning が表示される", async ({
      context,
      page,
    }) => {
      const link = await rewriteAdLink(page, 4, {
        href: DESTINATION,
        target: "_top",
        onclick: "window.open('about:blank')",
      });
      await Promise.all([
        context.waitForEvent("page"),
        clickAdWhileLoading(page, link),
      ]);
      await waitForWarningPage(page);
    });
  });

  test("修飾キーで新規タブに開いても Warning が表示される", async ({
    context,
    page,
  }) => {
    const [newPage] = await Promise.all([
      context.waitForEvent("page"),
      page
        .frameLocator("iframe >> nth=2")
        .locator("a")
        .first()
        .click({ modifiers: ["ControlOrMeta"] }),
    ]);
    await waitForWarningPage(newPage);
    expect(isWarning(page)).toBe(false);
  });

  test("ミドルクリックで新規タブに開いても Warning が表示される", async ({
    context,
    page,
  }) => {
    const [newPage] = await Promise.all([
      context.waitForEvent("page"),
      page
        .frameLocator("iframe >> nth=2")
        .locator("a")
        .first()
        .click({ button: "middle" }),
    ]);
    await waitForWarningPage(newPage);
    expect(isWarning(page)).toBe(false);
  });

  test("Enter キーで開いても Warning が表示される", async ({
    context,
    page,
  }) => {
    const link = await rewriteAdLink(page, 2, {
      href: DESTINATION,
      target: "_blank",
    });
    const [newPage] = await Promise.all([
      context.waitForEvent("page"),
      link.press("Enter"),
    ]);
    await waitForWarningPage(newPage);
    expect(isWarning(page)).toBe(false);
  });

  test("複数の広告を続けて新規タブに開いても取り違えない", async ({
    context,
    page,
  }) => {
    // NOTE: 期待される運営者が入れ替わると、正しい遷移先に Warning が表示され、
    // 不正な遷移先には表示されない
    const valid = await rewriteAdLink(page, 0, {
      href: "valid-dest.html",
      target: "_blank",
    });
    const invalid = await rewriteAdLink(page, 4, {
      href: "mismatch-dest.html",
      target: "_blank",
    });

    const pages: Page[] = [];
    context.on("page", (opened) => pages.push(opened));
    const modifiers: "ControlOrMeta"[] = ["ControlOrMeta"];
    await valid.click({ modifiers });
    await invalid.click({ modifiers });
    await valid.click({ modifiers });

    await expect
      .poll(
        () =>
          pages.map((opened) =>
            isWarning(opened) ? "warning" : new URL(opened.url()).pathname,
          ),
        { timeout: 15_000 },
      )
      .toEqual([
        "/examples/valid-dest.html",
        "warning",
        "/examples/valid-dest.html",
      ]);
    // 遅れて Warning が表示されないことを確かめる
    await page.waitForTimeout(3000);
    expect(pages.map(isWarning)).toEqual([false, true, false]);
  });

  test("何も開かない広告クリックの後に、広告でないリンクを開いても検証しない", async ({
    context,
    page,
  }) => {
    const ad = await rewriteAdLink(page, 4, {
      href: "mismatch-dest.html",
      onclick: "event.preventDefault()",
    });
    await ad.click();
    await page.evaluate(() => {
      const a = document.createElement("a");
      a.id = "not-ad";
      a.href = "/examples/mismatch-dest.html";
      a.target = "_blank";
      a.textContent = "広告でないリンク";
      document.body.prepend(a);
    });

    const [newPage] = await Promise.all([
      context.waitForEvent("page"),
      page.locator("#not-ad").click(),
    ]);
    await newPage.waitForLoadState("load");
    await newPage.waitForTimeout(3000);
    expect(newPage.url()).toContain("/examples/mismatch-dest.html");
  });
});

test("有効期限を過ぎた照合結果は、履歴の移動で復元しない", async ({
  context,
  page,
}) => {
  await page.goto(VERIFY_LINK_PAGE);
  await ensureServiceWorker(context, page);
  await page.frameLocator("iframe >> nth=0").locator("a").first().click();
  await page.waitForURL((url) =>
    url.href.includes("/examples/valid-dest.html"),
  );
  const worker = context.serviceWorkers()[0];
  if (!worker) throw new Error("Service Worker が起動しているはず");

  // 保持した照合結果を、有効期限を過ぎたものにする
  /* eslint-disable no-await-in-loop -- Service Worker内で逐次ポーリングするため意図的 */
  await worker.evaluate(async () => {
    type Cache = Record<number, Record<string, { validUntil?: string }>>;
    for (let i = 0; i < 50; i++) {
      const { verificationCache } =
        await chrome.storage.session.get("verificationCache");
      const cache = verificationCache as Cache | undefined;
      const results = Object.values(cache ?? {}).flatMap(Object.values);
      if (results.some(({ validUntil }) => validUntil)) {
        const expired = Object.fromEntries(
          Object.entries(cache ?? {}).map(([tabId, byUrl]) => [
            tabId,
            Object.fromEntries(
              Object.entries(byUrl).map(([url, result]) => [
                url,
                { ...result, validUntil: new Date(0).toISOString() },
              ]),
            ),
          ]),
        );
        await chrome.storage.session.set({ verificationCache: expired });
        return;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
    }
    throw new Error("照合結果を保持しているはず");
  });
  /* eslint-enable no-await-in-loop */

  await page.goBack();
  // NOTE: 照合結果はメモリにも読み込まれているため、Service Worker を止めて
  // 書き換えた結果を読み込ませる
  const cdp = await context.newCDPSession(page);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await page.goForward();
  await page.waitForLoadState("load");
  await page.waitForTimeout(1000);

  const restarted = context.serviceWorkers()[0] ?? worker;
  const { verificationResults } = await restarted.evaluate(() =>
    chrome.storage.session.get("verificationResults"),
  );
  expect(Object.keys(verificationResults ?? {})).toHaveLength(0);
});

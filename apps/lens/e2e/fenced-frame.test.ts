import { mergeTests, type BrowserContext } from "@playwright/test";
import { test as base, expect } from "./fixtures";
import { test as siteProfileTest } from "./site-profile-fixtures";

const test = mergeTests(base, siteProfileTest);

// NOTE: URL から FencedFrameConfig を作るには、開発用の機能フラグが要る
test.use({
  browserArgs: [
    "--enable-features=FencedFrames,FencedFramesAPIChanges,FencedFramesDefaultMode,FencedFramesDeveloperMode",
  ],
});

const origin = "http://localhost:8080";

/** アクティブなタブのランチャーアイコンのツールチップ */
async function launcherTitleOf(context: BrowserContext) {
  const [worker] = context.serviceWorkers();
  const sw = worker ?? (await context.waitForEvent("serviceworker"));
  return sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true });
    return tab?.id === undefined
      ? ""
      : chrome.action.getTitle({ tabId: tab.id });
  });
}

test("fenced frame の中の iframe の CA は、無効でもランチャーアイコンの判定に入れない", async ({
  context,
  page,
  missingSiteProfile: _,
}) => {
  const html = (body: string) => `<!doctype html><meta charset="utf-8">${body}`;
  /** fenced frame の中の文書として返す。fenced frame の中の文書は、子孫も含めてこの見出しが要る */
  const inFencedFrame = (body: string) => ({
    contentType: "text/html",
    headers: { "Supports-Loading-Mode": "fenced-frame" },
    body: html(body),
  });
  const { promise: served, resolve: serve } = Promise.withResolvers<void>();
  // NOTE: fenced frame の外の iframe には有効な CA を、中の iframe には復号できない
  // CA を置く
  await page.route(`${origin}/examples/fenced-top.html`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: html(`
        <iframe src="./cas-2.html"></iframe>
        <fencedframe id="ad" style="width: 300px; height: 150px"></fencedframe>
        <script>
          document.getElementById("ad").config = new FencedFrameConfig(
            new URL("./fenced.html", location.href).href,
          );
        </script>`),
    }),
  );
  await page.route(`${origin}/examples/fenced.html`, (route) =>
    route.fulfill(
      inFencedFrame(`<iframe src="./in-fenced-frame.html"></iframe>`),
    ),
  );
  await page.route(`${origin}/examples/in-fenced-frame.html`, async (route) => {
    await route.fulfill(
      inFencedFrame(
        `<script type="application/ca-set+json">["eyJhbGciOiJFUzI1NiJ9.e30.AA"]</script>`,
      ),
    );
    serve();
  });
  await page.goto(`${origin}/examples/fenced-top.html`);
  await served;
  // NOTE: 中の iframe の結果は保持されないため、検証が進む時間を置いてから見る
  await page.waitForTimeout(1000);

  await expect
    .poll(() => launcherTitleOf(context))
    .toBe(
      "一部の提供者の情報を確認できます。サイト運営者の情報は確認できません",
    );
});

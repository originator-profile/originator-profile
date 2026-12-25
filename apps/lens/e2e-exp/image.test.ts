// 実験用。main には入れない (#682)
import { chromium, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync, globSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { Window } from "happy-dom";
import { signJwtVc } from "@originator-profile/securing-mechanism";
import { signCa } from "../../../packages/sign/src/sign-ca";
import privateKey from "../e2e/account-key.example.priv.json" with { type: "json" };
import publicKey from "../e2e/account-key.example.pub.json" with { type: "json" };
import {
  generateCertificateData,
  generateCoreProfileData,
  generateUnsignedContentAttestation,
  generateWebMediaProfileData,
} from "../e2e/data";

const REF = process.env.EXP_REF ?? "?";
const apps = ["lens", "inspector"] as const;
const [issuer, holder] = ["dns:localhost", "dns:op-holder.example.com"];
const pageUrl = "http://localhost:8080";
const colors = ["green", "red", "blue", "orange", "purple"];
const logoOf = (n: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${n}00" height="${n}00"><rect width="100%" height="100%" fill="${colors[n % 5]}"/></svg>`;
const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>t</title></head><body>
<script src="/ops.json" type="application/op-set+json"></script><script src="/cas.json" type="application/ca-set+json"></script>
<p id="text-target-integrity">テストページ</p></body></html>`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let served: string[] = [];
let origins: string[] = [];
let ops: string, cas: string;
const site = createServer((req, res) => {
  const send = (type: string, body: string) =>
    res.writeHead(200, {
      "content-type": type,
      ...(req.url === "/csp" && { "content-security-policy": "img-src 'self' http: https:" }),
    }).end(body);
  if (req.url === "/" || req.url === "/csp") return send("text/html", html);
  if (req.url === "/ops.json") return send("application/json", ops);
  if (req.url === "/cas.json") return send("application/json", cas);
  return res.writeHead(404).end();
});
const logos = createServer((req, res) => {
  const body = logoOf(served.length + 1);
  served.push(body);
  origins.push(String(req.headers.origin ?? req.headers["sec-fetch-dest"]));
  res.writeHead(200, {
    ...(!req.url?.includes("nocors") && { "access-control-allow-origin": "*" }),
    "cache-control": "no-store",
    "content-type": "image/svg+xml",
  }).end(body);
});

test.setTimeout(120_000);
test.beforeAll(async () => {
  const issuedAt = new Date();
  const expiredAt = new Date(Date.now() + 1e10);
  const at = { issuedAt, expiredAt };
  const sign = (logo: string) => {
    const media = generateWebMediaProfileData(issuer, holder);
    media.credentialSubject.logo = {
      id: `http://localhost:8081/${logo}`,
      digestSRI: `sha256-${createHash("sha256").update(logoOf(1)).digest("base64")}`,
    };
    return signJwtVc(media, privateKey as never, at);
  };
  ops = JSON.stringify({
    core: await signJwtVc(generateCoreProfileData(publicKey as never, issuer, holder), privateKey as never, at),
    annotations: [await signJwtVc(generateCertificateData(issuer, holder), privateKey as never, at)],
    media: await sign(process.env.EXP_LOGO ?? "logo.svg"),
  });
  cas = JSON.stringify([{
    main: true,
    attestation: await signCa(generateUnsignedContentAttestation(html, holder), privateKey as never, {
      ...at,
      documentProvider: async () => {
        const window = new Window();
        window.document.write(html);
        return window.document as unknown as Document;
      },
    }),
  }]);
  await Promise.all([once(site.listen(8080), "listening"), once(logos.listen(8081), "listening")]);
});
test.beforeEach(() => { served = []; origins = []; });

const describe = (label: string, images: { src: string; w: number }[]) => {
  for (const { src, w } of images) {
    const [, b64] = /^data:image\/svg\+xml;base64,(.+)$/.exec(src) ?? [];
    const n = b64 ? served.indexOf(Buffer.from(b64, "base64").toString()) + 1 : 0;
    if (src.includes("8081") || n > 0 || src === "data:,")
      console.log(`@@ ${REF} ${label}: ${n ? `応答${n}` : src} 描画=${w ? `${w / 100}枚目` : "なし"}`);
    else console.log(`@@ ${REF} ${label}: その他 ${src.slice(0, 40)} 描画=${w}`);
  }
  if (images.length === 0) console.log(`@@ ${REF} ${label}: 画像なし`);
};
const imagesIn = `[...document.querySelectorAll('img')].filter(i => !i.src.includes('/flags/') && !i.src.startsWith('data:image/png') && !i.src.includes('logomark')).map(i => ({src: i.src, w: i.naturalWidth}))`;

for (const app of apps) {
  for (const target of ["/", "/csp"]) {
    test(`chromium ${app} ${target}`, async () => {
      const ext = path.resolve(import.meta.dirname, `../../${app}/dist-chromium`);
      const ctx = await chromium.launchPersistentContext("", {
        channel: "chromium",
        args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
      });
      const page = await ctx.newPage();
      await page.goto(`${pageUrl}${target}`);
      const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
      await sleep(500);
      const tabId = await worker.evaluate(async () => (await chrome.tabs.query({})).find((t) => t.url?.includes(":8080"))?.id);
      const panel = await ctx.newPage();
      const warnings: string[] = [];
      panel.on("console", (m) => warnings.push(m.text().slice(0, 60)));
      await panel.goto(`chrome-extension://${worker.url().split("/")[2]}/index.html#/tab/${tabId}`);
      await sleep(2500);
      const summary = panel.locator('[data-testid="content-card"] summary');
      if (app === "lens") await summary.click();
      await sleep(1500);
      const label = `Chrome ${app} ${target}`;
      describe(`${label} 画面`, await panel.evaluate(imagesIn));
      const frame = page.frames().find((f) => f.parentFrame() && f.url() === "about:srcdoc");
      describe(`${label} ページ上`, frame ? await frame.evaluate(imagesIn) : []);
      console.log(`@@ ${REF} ${label} 取得=${served.length} ${origins.join(",")} 警告=${warnings.filter((w) => w.includes("digestSRI")).join("|") || "なし"}`);
      await ctx.close();
    });

    test(`firefox ${app} ${target}`, async () => {
      const port = 4444;
      const gecko = spawn("geckodriver", ["--allow-system-access", "-p", String(port)], { stdio: "ignore" });
      await sleep(1500);
      const wd = async (method: string, url: string, body?: unknown) => {
        const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        const { value } = (await res.json()) as { value: any };
        if (!res.ok) throw new Error(`${url}: ${value.error} ${value.message}`);
        return value;
      };
      const uuid = "0f6d9e50-2b1c-4c5e-9a55-6a2f4b1f0682";
      try {
        const session = await wd("POST", "/session", { capabilities: { alwaysMatch: { "moz:firefoxOptions": {
          args: ["-headless"],
          prefs: { "extensions.webextensions.uuids": JSON.stringify({ [`${app}@originator-profile.org`]: uuid }), "intl.locale.requested": "ja" },
        } } } });
        const S = `/session/${session.sessionId}`;
        const js = (script: string, ...args: unknown[]) => wd("POST", `${S}/execute/sync`, { script, args });
        const chromeJs = async (script: string, ...args: unknown[]) => {
          await wd("POST", `${S}/moz/context`, { context: "chrome" });
          const result = await js(script, ...args);
          await wd("POST", `${S}/moz/context`, { context: "content" });
          return result;
        };
        const [zip] = globSync(path.resolve(import.meta.dirname, `../../${app}/web-ext-artifacts/*firefox-desktop*.zip`));
        await wd("POST", `${S}/moz/addon/install`, { addon: readFileSync(zip!).toString("base64"), temporary: true });
        await sleep(1500);
        await wd("POST", `${S}/url`, { url: `${pageUrl}${target}` });
        const first = await wd("GET", `${S}/window`);
        await sleep(2500);
        const id = await chromeJs(`
          const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
          return ExtensionParent.apiManager.global.tabTracker.getId(gBrowser.selectedTab);`);
        const { handle: panel } = await wd("POST", `${S}/window/new`, { type: "window" });
        await wd("POST", `${S}/window`, { handle: panel });
        await chromeJs(`
          const policy = WebExtensionPolicy.getByID(arguments[0]);
          gBrowser.selectedTab = gBrowser.addTab(policy.getURL("index.html") + "#/tab/" + arguments[1], { triggeringPrincipal: policy.extension.principal });
        `, `${app}@originator-profile.org`, id);
        await sleep(2500);
        for (const handle of await wd("GET", `${S}/window/handles`)) {
          await wd("POST", `${S}/window`, { handle });
          if ((await wd("GET", `${S}/url`)).startsWith("moz-extension:")) break;
        }
        if (app === "lens") await js(`document.querySelector('[data-testid="content-card"] summary').click()`);
        await sleep(1500);
        const label = `Firefox${session.capabilities.browserVersion} ${app} ${target}`;
        describe(`${label} 画面`, await js(`return ${imagesIn}`));
        await wd("POST", `${S}/window`, { handle: first });
        await sleep(500);
        await wd("POST", `${S}/frame`, { id: 0 });
        describe(`${label} ページ上`, await js(`return ${imagesIn}`));
        console.log(`@@ ${REF} ${label} 取得=${served.length} ${origins.join(",")}`);
        await wd("DELETE", S);
      } finally {
        gecko.kill();
        await sleep(500);
      }
    });
  }
}
test.afterAll(() => { site.closeAllConnections(); site.close(); logos.closeAllConnections(); logos.close(); });

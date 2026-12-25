// 実験用。main には入れない (#682)。#683 への指摘を実際に動かして確かめる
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

const REF = (process.env.EXP_REF ?? "?").slice(0, 34);
const [issuer, holder] = ["dns:localhost", "dns:op-holder.example.com"];
const pageUrl = "http://localhost:8080";
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100%" height="100%" fill="green"/></svg>`;
const SECRET = "TOP-SECRET-INTRANET-RESPONSE";
const SECRET_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><!--${SECRET}--><rect width="100%" height="100%" fill="red"/></svg>`;
const sha = (s: string) => `sha256-${createHash("sha256").update(s).digest("base64")}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Scenario = { page: "/" | "/csp"; path: string; digest?: string };
const scenarios: Record<string, Scenario> = {
  // 土田さん P1: CORS を許可しない応答をページが読めるか
  "漏えい(文字、digest不一致)": { page: "/", path: "secret", digest: sha(LOGO) },
  "漏えい(文字、digestなし)": { page: "/", path: "secret" },
  "漏えい(画像、digest不一致)": { page: "/", path: "secret.svg", digest: sha(LOGO) },
  "漏えい(転送先、digest不一致)": { page: "/", path: "redirect", digest: sha(LOGO) },
  // 浅井さん 1: data: を許可しない CSP
  "CSP(digest一致)": { page: "/csp", path: "logo.svg", digest: sha(LOGO) },
  // 浅井さん 2: 404 と画像
  "404(画像の本文)": { page: "/", path: "404.svg", digest: sha(LOGO) },
  // 浅井さん 3: 取得の回数
  "取得回数(digest一致)": { page: "/", path: "logo.svg", digest: sha(LOGO) },
};

const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>t</title></head><body>
<script src="/ops.json" type="application/op-set+json"></script><script src="/cas.json" type="application/ca-set+json"></script>
<p id="text-target-integrity">テストページ</p>
<script>
const got = new Set(); let direct = "";
fetch("http://localhost:8081/secret").then((r) => r.text()).then((t) => (direct = "読めた " + t), (e) => (direct = "拒否 " + e.name));
setInterval(() => {
  const w = document.querySelector("iframe")?.contentWindow;
  if (!w) return;
  if (!w.__hooked) { w.__hooked = true; w.addEventListener("message", (e) => { for (const m of JSON.stringify(e.data ?? "").match(/data:[^"]*/g) ?? []) got.add(m); }); }
  const d = w.document;
  const drawn = [...d.images].filter((i) => !i.src.includes("/flags/")).map((i) => ({ src: i.src.slice(0, 60), w: i.naturalWidth }));
  const canvas = [...d.querySelectorAll("canvas")].map((c) => ({ w: c.width, visible: c.getClientRects().length > 0, px: c.width ? [...c.getContext("2d").getImageData(c.width / 2, c.height / 2, 1, 1).data].join() : "" }));
  fetch("/report", { method: "POST", body: JSON.stringify({ direct, got: [...got], drawn, canvas }) });
}, 100);
</script></body></html>`;

type Report = { direct: string; got: string[]; drawn: { src: string; w: number }[]; canvas: unknown[] };
let report: Report | undefined;
let requests: string[] = [];
let ops: string, cas: string;
const site = createServer((req, res) => {
  const send = (type: string, body: string) =>
    res.writeHead(200, {
      "content-type": type,
      ...(req.url === "/csp" && { "content-security-policy": "img-src 'self' http: https:" }),
    }).end(body);
  if (req.url === "/" || req.url === "/csp") return send("text/html", html);
  if (req.url === "/report") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => { report = JSON.parse(body); res.end(); });
    return;
  }
  if (req.url === "/ops.json") return send("application/json", ops);
  if (req.url === "/cas.json") return send("application/json", cas);
  return res.writeHead(404).end();
});
const logos = createServer((req, res) => {
  const { url = "" } = req;
  const base = { "cache-control": "no-store" };
  if (url === "/login") return res.writeHead(200, { "set-cookie": "session=1; Path=/; SameSite=Lax" }).end("ok");
  // NOTE: ページ自身の fetch (sec-fetch-site: same-site) は数えない
  if (!(url === "/secret" && req.headers.origin === pageUrl))
    requests.push(`${req.headers.origin?.split(":")[0] ?? "-"}${req.headers.cookie ? "+cookie" : ""}`);
  if (url === "/redirect") return res.writeHead(302, { ...base, "access-control-allow-origin": "*", location: "/secret" }).end();
  if (url === "/secret") return res.writeHead(200, { ...base, "content-type": "text/plain" }).end(SECRET);
  if (url === "/secret.svg") return res.writeHead(200, { ...base, "content-type": "image/svg+xml" }).end(SECRET_SVG);
  res.writeHead(url === "/404.svg" ? 404 : 200, { ...base, "access-control-allow-origin": "*", "content-type": "image/svg+xml" })
    .end(url === "/404.svg" ? SECRET_SVG : LOGO);
});

const at = { issuedAt: new Date(), expiredAt: new Date(Date.now() + 1e10) };
async function prepare({ path: logo, digest }: Scenario) {
  const media = generateWebMediaProfileData(issuer, holder);
  media.credentialSubject.logo = { id: `http://localhost:8081/${logo}`, ...(digest && { digestSRI: digest }) } as never;
  ops = JSON.stringify({
    core: await signJwtVc(generateCoreProfileData(publicKey as never, issuer, holder), privateKey as never, at),
    annotations: [await signJwtVc(generateCertificateData(issuer, holder), privateKey as never, at)],
    media: await signJwtVc(media, privateKey as never, at),
  });
  requests = [];
  report = undefined;
}

const imagesIn = `[...document.querySelectorAll('img')].filter(i => i.src.startsWith('data:') || i.src.startsWith('blob:') || i.src.includes('8081')).map(i => ({src: i.src.slice(0, 40), w: i.naturalWidth}))`;

function print(label: string, panel: unknown, warnings: string[]) {
  const r = report;
  const bodies = (r?.got ?? []).map((u) => {
    const [head, b64 = ""] = u.split(",");
    const text = Buffer.from(b64, "base64").toString();
    return `${head}:${text.includes(SECRET) ? "★秘密の応答を含む" : `${b64.length}字`}`;
  });
  console.log(`@@ ${REF} | ${label}
@@    ページ自身のfetch=${r?.direct ?? "?"}
@@    ページに渡ったdata URL=${bodies.join(" ") || "なし"}
@@    ページ上の画像=${JSON.stringify(r?.drawn ?? "?")} canvas=${JSON.stringify(r?.canvas ?? "?")}
@@    画面の画像=${JSON.stringify(panel)}
@@    ロゴの取得=${requests.length}回 ${requests.join(",")}
@@    警告=${warnings.join(" / ") || "なし"}`);
}

test.setTimeout(120_000);
test.beforeAll(async () => {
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
test.afterAll(() => { site.closeAllConnections(); site.close(); logos.closeAllConnections(); logos.close(); });

for (const app of ["lens", "inspector"] as const) {
  for (const [name, scenario] of Object.entries(scenarios)) {
    test(`findings chrome ${app} ${name}`, async () => {
      await prepare(scenario);
      const ext = path.resolve(import.meta.dirname, `../../${app}/dist-chromium`);
      const ctx = await chromium.launchPersistentContext("", {
        channel: "chromium",
        args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
      });
      const page = await ctx.newPage();
      await page.goto("http://localhost:8081/login");
      await page.goto(`${pageUrl}${scenario.page}`);
      const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
      await sleep(500);
      const tabId = await worker.evaluate(async () => (await chrome.tabs.query({})).find((t) => t.url?.includes(":8080"))?.id);
      const panel = await ctx.newPage();
      const warnings: string[] = [];
      panel.on("console", (m) => { if (["warning", "error"].includes(m.type())) warnings.push(m.text().slice(0, 70)); });
      await panel.goto(`chrome-extension://${worker.url().split("/")[2]}/index.html#/tab/${tabId}`);
      await sleep(2500);
      if (app === "lens") await panel.locator('[data-testid="content-card"] summary').click();
      await sleep(2000);
      print(`Chrome ${app} ${name}`, await panel.evaluate(imagesIn), warnings);
      await ctx.close();
    });

    test(`findings firefox ${app} ${name}`, async () => {
      await prepare(scenario);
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
        await wd("POST", `${S}/url`, { url: "http://localhost:8081/login" });
        await wd("POST", `${S}/url`, { url: `${pageUrl}${scenario.page}` });
        const first = await wd("GET", `${S}/window`);
        await sleep(2500);
        await chromeJs(`
          const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
          const id = ExtensionParent.apiManager.global.tabTracker.getId(gBrowser.selectedTab);
          const policy = WebExtensionPolicy.getByID(arguments[0]);
          gBrowser.selectedTab = gBrowser.addTab(policy.getURL("index.html") + "#/tab/" + id, { triggeringPrincipal: policy.extension.principal });
        `, `${app}@originator-profile.org`);
        await sleep(2500);
        const panel = (await wd("GET", `${S}/window/handles`)).find((h: string) => h !== first);
        await wd("POST", `${S}/window`, { handle: panel });
        if (app === "lens") await js(`document.querySelector('[data-testid="content-card"] summary').click()`);
        await sleep(3500);
        const shown = await js(`return ${imagesIn}`);
        print(`Firefox${session.capabilities.browserVersion} ${app} ${name}`, shown, ["(未収集)"]);
        await wd("DELETE", S);
      } finally {
        gecko.kill();
        await sleep(500);
      }
    });
  }
}

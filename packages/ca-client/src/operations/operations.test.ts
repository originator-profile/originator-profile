import type { UnsignedContentAttestation } from "@originator-profile/model";
import { JSDOM } from "jsdom";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import type { CasLocation } from "../cas/source.ts";
import { CaClientError, CaClientErrorCode, isUnauthorized } from "../errors.ts";
import { parseCaConfig, pathPatternToRegExp, type CaConfig } from "./config.ts";
import { inject } from "./inject.ts";
import { buildUnsignedCa } from "./page.ts";
import { renew } from "./renew.ts";
import { signCaFile } from "./sign.ts";
import { sync, UnissuablePagesError } from "./sync.ts";
import {
  expIn,
  honestSigner,
  inRoot,
  ISSUER,
  jwt,
  payloadOf,
  SELECTOR,
  textIntegrity,
} from "./test-utils.ts";

const page = (body: string, head = "", casScript = true) =>
  `<html lang="ja"><head><title>サイト名 | 記事</title><meta name="description" content="説明">${casScript ? `<script type="application/ca-set+json" src="/cas/a.cas.json"></script>` : ""}${head}</head><body>${body}</body></html>`;
const ARTICLE_BODY = `<article><h1 itemprop="headline">見出し</h1><time itemprop="datePublished" datetime="2026-01-01T00:00:00Z">1月1日</time><div itemprop="articleBody">本文</div></article>`;
const ARTICLE = page(ARTICLE_BODY);
/** CAS script なしの HTML。inject テストの初期状態用。 */
const BARE = page(ARTICLE_BODY, "", false);

const site = (over: Record<string, unknown> = {}) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ca-test-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const config = parseCaConfig(
    {
      issuer: ISSUER,
      distDir: "dist",
      publicDir: "public",
      origins: ["https://example.com", "http://localhost:4321"],
      selectors: [{ path: "/list", selector: "main" }, { selector: SELECTOR }],
      exclude: ["/preview-*"],
      defaults: { author: ["発行者"], genre: "technology" },
      ...over,
    },
    root,
  );
  const writeHtml = (path: string, html: string) => {
    const file = join(config.distDir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, html);
    return file;
  };
  const upsertOwnCa = (
    payload: Record<string, unknown>,
    name = "a.cas.json",
  ) => {
    const file = join(config.publicDir, "cas", name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify([jwt({ issuer: ISSUER, ...payload })]));
    return file;
  };
  return {
    root,
    config,
    writeHtml,
    upsertOwnCa,
    casFile: join(config.publicDir, "cas", "a.cas.json"),
  };
};

const build = (config: CaConfig, html: string, pathname = "/news/a") => {
  const dom = new JSDOM(html);
  try {
    return buildUnsignedCa({
      config,
      document: dom.window.document,
      pathname,
      recorded: undefined,
      contentPath: "dist/news/a/index.html",
    });
  } finally {
    dom.window.close();
  }
};

const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected to throw");
};

const caError = (code: CaClientErrorCode, message?: RegExp) => ({
  name: expect.stringMatching(/Error$/),
  code,
  ...(message ? { message: expect.stringMatching(message) } : {}),
});

const configError = (field: RegExp) => caError(CaClientErrorCode.Config, field);

test("config: issuer は dns: で始まり、selectors は必須", () => {
  expect(
    thrownBy(() =>
      parseCaConfig(
        { issuer: "example.com", selectors: [{ selector: "a" }] },
        "/",
      ),
    ),
  ).toMatchObject(configError(/issuer/));
  expect(
    thrownBy(() => parseCaConfig({ issuer: "dns:example.com" }, "/")),
  ).toMatchObject(configError(/selectors/));
});

test("config: selectors.path は parse 時に pathRe へコンパイルする", () => {
  const config = parseCaConfig(
    {
      issuer: "dns:example.com",
      selectors: [{ path: "/list", selector: "main" }, { selector: "article" }],
    },
    "/",
  );
  expect(config.selectors[0].pathRe?.test("/list")).toBeTruthy();
  expect(config.selectors[0].pathRe?.test("/news")).toBeFalsy();
  expect(config.selectors[1].pathRe).toBeUndefined();
});

test("config: exclude はパス glob で pathname に照合する", () => {
  const matches = (pattern: string, pathname: string) =>
    pathPatternToRegExp(pattern).test(pathname);

  expect(matches("/about", "/about")).toBeTruthy();
  expect(matches("/about", "/about/team")).toBeFalsy();
  expect(matches("/preview-*", "/preview-news")).toBeTruthy();
  expect(matches("/preview-*", "/news/preview-x")).toBeFalsy();
  expect(matches("/drafts/**", "/drafts")).toBeFalsy();
  expect(matches("/drafts/**", "/drafts/a/b")).toBeTruthy();
  expect(matches("preview-*", "/preview-news")).toBeTruthy();
  expect(matches("/a?b", "/a?b")).toBeTruthy();
  expect(matches("/a?b", "/axb")).toBeFalsy();
  expect(
    parseCaConfig(
      {
        issuer: "dns:example.com",
        selectors: [{ selector: "a" }],
        exclude: ["/preview-*"],
      },
      "/",
    ).excludeRe[0].test("/preview-news"),
  ).toBeTruthy();
  expect(
    thrownBy(() =>
      parseCaConfig(
        {
          issuer: "dns:example.com",
          selectors: [{ selector: "a" }],
          exclude: [""],
        },
        "/",
      ),
    ),
  ).toMatchObject(configError(/exclude/));
});

test("page: microdata を OGP と <title> より優先して読む", () => {
  const { config } = site();

  const uca = build(config, ARTICLE);

  expect(uca.credentialSubject).toStrictEqual({
    type: "Article",
    headline: "見出し",
    description: "説明",
    author: ["発行者"],
    datePublished: "2026-01-01T00:00:00Z",
    genre: "technology",
  });
  expect(uca.allowedUrl).toStrictEqual([
    "https://example.com/news/a(/?)",
    "http://localhost:4321/news/a(/?)",
  ]);
  expect(uca.target).toStrictEqual([
    {
      type: "TextTargetIntegrity",
      cssSelector: SELECTOR,
      content: "dist/news/a/index.html",
    },
  ]);
});

test("page: microdata が無ければ og: と article: の meta、最後に <title> を読む", () => {
  const { config } = site();

  const uca = build(
    config,
    page(
      `<div itemprop="articleBody">本文</div><img class="target-integrity" integrity="sha256-img">`,
      `<meta property="og:title" content="OG 見出し"><meta property="article:published_time" content="2026-02-02T00:00:00Z"><meta property="og:image" content="https://example.com/og.png">`,
    ),
  );

  expect(uca.credentialSubject.headline).toBe("OG 見出し");
  expect(uca.credentialSubject.datePublished).toBe("2026-02-02T00:00:00Z");
  expect(uca.credentialSubject.image).toStrictEqual({
    id: "https://example.com/og.png",
  });
  expect(uca.target).toHaveLength(1);
  expect(
    build(config, page(`<div itemprop="articleBody">本文</div>`))
      .credentialSubject.headline,
  ).toBe("サイト名 | 記事");
});

test("page: パスに合う最初の selectors を使う", () => {
  const { config } = site();

  const uca = build(config, page(`<main>一覧</main>`), "/list");

  expect(uca.target[0].cssSelector).toBe("main");
});

test("sync: picture の候補を CSS セレクター付きで発行し、候補の変更を検出する", async () => {
  const s = site({ externalResources: [{ selector: "#hero" }] });
  const html = page(`${ARTICLE_BODY}
    <picture id="hero">
      <source srcset="wide,hero.png 1x, wide-2x.png 2x" media="(min-width: 1000px)">
      <img src="hero.png" srcset="hero-2x.png 2x">
    </picture>`);
  const assets = ["wide,hero.png", "wide-2x.png", "hero.png", "hero-2x.png"];
  s.writeHtml("news/a/index.html", html);
  for (const asset of assets) {
    s.writeHtml(`news/a/${asset}`, asset);
  }
  const signed: UnsignedContentAttestation[] = [];
  await sync(s.config, { check: false, signer: honestSigner(signed) });
  expect(signed[0].target[1]).toEqual({
    type: "ExternalResourceTargetIntegrity",
    cssSelector: "#hero",
    integrity: assets
      .map(
        (asset) =>
          `sha256-${createHash("sha256").update(asset).digest("base64")}`,
      )
      .sort()
      .join(" "),
  });
  expect((await sync(s.config, { check: true })).pages[0].status).toBe("ok");
  s.writeHtml("news/a/wide-2x.png", "changed image");
  expect((await sync(s.config, { check: true })).pages[0]).toMatchObject({
    status: "drifted",
    drift: ["target"],
  });
  await sync(s.config, { check: false, signer: honestSigner(signed) });
  expect(signed[1].target[1]).toMatchObject({ cssSelector: "#hero" });
  expect((await sync(s.config, { check: true })).pages[0].status).toBe("ok");
});

test("sync --check: 未発行を missing、HTML が変わったものを drifted、参照の無い CAS を orphan にする", async () => {
  const s = site();
  s.writeHtml("news/a/index.html", ARTICLE);
  s.writeHtml(
    "news/b/index.html",
    ARTICLE.replace("/cas/a.cas.json", "/cas/b.cas.json"),
  );
  s.writeHtml(
    "preview-news/index.html",
    ARTICLE.replace("/cas/a.cas.json", "/cas/p.cas.json"),
  );
  s.upsertOwnCa({
    target: [
      {
        type: "TextTargetIntegrity",
        cssSelector: SELECTOR,
        integrity: "sha256-old",
      },
    ],
  });
  s.upsertOwnCa({}, "p.cas.json");
  const orphan = s.upsertOwnCa({}, "gone.cas.json");

  const report = await sync(s.config, { check: true });

  expect(report.pages.map((p) => [p.pathname, p.status])).toStrictEqual([
    ["/news/a", "drifted"],
    ["/news/b", "missing"],
  ]);
  expect(report.orphans).toStrictEqual([orphan]);
});

test("sync --check: CA を作れないページがあれば失敗する", async () => {
  const s = site();
  s.writeHtml("news/a/index.html", page("<p>itemprop なし</p>"));

  const error = await sync(s.config, { check: true }).catch((e) => e);
  expect(error).toBeInstanceOf(UnissuablePagesError);
  expect(error).toBeInstanceOf(CaClientError);
  expect(error).toMatchObject({
    code: CaClientErrorCode.Validation,
    pages: [expect.objectContaining({ pathname: "/news/a" })],
  });
});

test("sync: missing と drifted だけを署名し、CA ID と記録済み selector を引き継いで照合する", async () => {
  const s = site();
  s.writeHtml("news/a/index.html", ARTICLE);
  s.upsertOwnCa({
    credentialSubject: { id: "urn:uuid:old" },
    target: [
      {
        type: "TextTargetIntegrity",
        cssSelector: "article",
        integrity: "sha256-old",
      },
    ],
  });
  const signed: UnsignedContentAttestation[] = [];

  const report = await sync(s.config, {
    check: false,
    signer: honestSigner(signed),
  });

  expect(signed.length).toBe(1);
  expect(signed[0].credentialSubject.id).toBe("urn:uuid:old");
  expect(signed[0].target[0].cssSelector).toBe("article");
  expect(report.issued).toStrictEqual([
    {
      pathname: "/news/a",
      cas: { path: s.casFile },
      action: "update",
    },
  ]);

  const again = await sync(s.config, {
    check: false,
    signer: honestSigner(signed),
  });
  expect(signed.length).toBe(1);
  expect(again.pages[0].status).toBe("ok");
  expect(again.issued).toStrictEqual([]);
});

test("sync: 照合し終えてから署名を始め、onScanned の結果は署名のあとも変わらない", async () => {
  const s = site();
  s.writeHtml("news/a/index.html", ARTICLE);
  s.writeHtml(
    "news/b/index.html",
    ARTICLE.replace("/cas/a.cas.json", "/cas/b.cas.json"),
  );
  const events: string[] = [];
  let scanned: unknown;
  let snapshot: unknown;

  const report = await sync(s.config, {
    check: false,
    signer: honestSigner(),
    onScanned: (scan) => {
      events.push(`scanned ${scan.pages.length}`);
      scanned = scan;
      snapshot = structuredClone(scan);
    },
    onIssued: (page) => events.push(`${page.action} ${page.pathname}`),
  });

  expect(events).toStrictEqual([
    "scanned 2",
    "create /news/a",
    "create /news/b",
  ]);
  expect(scanned).toStrictEqual(snapshot);
  expect(report.issued.map((page) => page.pathname)).toStrictEqual([
    "/news/a",
    "/news/b",
  ]);
});

test("sync: CA を作れないページは飛ばし、他のページは署名したうえで失敗する", async () => {
  const s = site();
  s.writeHtml("news/a/index.html", ARTICLE);
  s.writeHtml(
    "news/b/index.html",
    page("<p>itemprop なし</p>").replace("/cas/a.cas.json", "/cas/b.cas.json"),
  );
  const signed: UnsignedContentAttestation[] = [];

  const error = await sync(s.config, {
    check: false,
    signer: honestSigner(signed),
  }).catch((e) => e);

  expect(signed.length).toBe(1);
  expect(existsSync(s.casFile)).toBeTruthy();
  expect(error).toBeInstanceOf(UnissuablePagesError);
  expect((error as UnissuablePagesError).pages[0].problem).toBe(
    `no element matches ${SELECTOR}`,
  );
});

test("sync: og:image の digestSRI を distDir から計算し、画像差し替えを drifted として検知する", async () => {
  const s = site();
  const articleWithOgImage = ARTICLE.replace(
    "</head>",
    `<meta property="og:image" content="https://example.com/images/og.png"></head>`,
  );
  s.writeHtml("news/a/index.html", articleWithOgImage);
  s.writeHtml("images/og.png", "image-v1");
  const signed: UnsignedContentAttestation[] = [];

  await sync(s.config, { check: false, signer: honestSigner(signed) });
  expect(signed).toHaveLength(1);
  const firstDigest = (
    signed[0].credentialSubject.image as { digestSRI?: string }
  )?.digestSRI;
  expect(firstDigest).toMatch(/^sha256-/);
  expect((await sync(s.config, { check: true })).pages[0].status).toBe("ok");

  s.writeHtml("images/og.png", "image-v2");
  expect((await sync(s.config, { check: true })).pages[0]).toMatchObject({
    status: "drifted",
    drift: ["image"],
  });

  await sync(s.config, { check: false, signer: honestSigner(signed) });
  expect(signed).toHaveLength(2);
  expect(
    (signed[1].credentialSubject.image as { digestSRI?: string })?.digestSRI,
  ).not.toBe(firstDigest);
  expect((await sync(s.config, { check: true })).pages[0].status).toBe("ok");
});

test("sync: og:image のファイルが distDir に無ければ UnissuablePagesError で失敗する", async () => {
  const s = site();
  const articleWithMissingOgImage = ARTICLE.replace(
    "</head>",
    `<meta property="og:image" content="https://example.com/images/missing.png"></head>`,
  );
  s.writeHtml("news/a/index.html", articleWithMissingOgImage);

  const error = await sync(s.config, { check: true }).catch((e) => e);

  expect(error).toBeInstanceOf(UnissuablePagesError);
  expect((error as UnissuablePagesError).pages[0].problem).toContain(
    "cannot compute digestSRI for image https://example.com/images/missing.png",
  );
});

test("sync --check: 外部オリジンの og:image はローカル計算を飛ばしてネットワークに出ない", async () => {
  const s = site();
  const articleWithExternalOgImage = ARTICLE.replace(
    "</head>",
    `<meta property="og:image" content="https://cdn.other.invalid/og.png"></head>`,
  );
  s.writeHtml("news/a/index.html", articleWithExternalOgImage);

  const report = await sync(s.config, { check: true });
  expect(report.pages[0]).toMatchObject({
    pathname: "/news/a",
    status: "missing",
  });
  expect(report.pages[0].problem).toBeUndefined();
});

test("sync: 署名結果が HTML と一致しなければ失敗する", async () => {
  const s = site();
  s.writeHtml("news/a/index.html", ARTICLE);
  const stale = {
    sign: async () =>
      jwt({
        target: [
          {
            type: "TextTargetIntegrity",
            cssSelector: SELECTOR,
            integrity: "sha256-stale",
          },
        ],
      }),
  };

  await expect(
    sync(s.config, { check: false, signer: stale }),
  ).rejects.toMatchObject(caError(CaClientErrorCode.Verification, /\/news\/a/));
});

test("sync と renew: CA Server のエラーは code と status を保ったまま、どのページか分かる形で投げる", async () => {
  const s = site();
  inRoot(s.root);
  s.writeHtml("news/a/index.html", ARTICLE);
  s.upsertOwnCa({ exp: expIn(1) });
  const unauthorized = () =>
    Promise.reject(
      new CaClientError("CA signing failed: HTTP 401", {
        code: CaClientErrorCode.Http,
        status: 401,
      }),
    );
  const signer = { sign: unauthorized, reSign: unauthorized };

  const signError = await sync(s.config, { check: false, signer }).catch(
    (error) => error,
  );
  const renewError = await renew(s.config, { signer, all: true }).catch(
    (error) => error,
  );

  expect(isUnauthorized(signError)).toBe(true);
  expect(signError.message).toMatch(/^sign \/news\/a: /);
  expect(isUnauthorized(renewError)).toBe(true);
  expect(renewError.message).toMatch(/^renew public\/cas\/a\.cas\.json: /);
});

const readJwt = (file: string): string =>
  JSON.parse(readFileSync(file, "utf-8"))[0];

const matching = (
  config: CaConfig,
  html: string,
  exp: number,
  pathname = "/news/a",
) => {
  const uca = build(config, html, pathname);
  return {
    exp,
    credentialSubject: uca.credentialSubject,
    allowedUrl: uca.allowedUrl,
    target: [
      {
        type: "TextTargetIntegrity",
        cssSelector: SELECTOR,
        integrity: textIntegrity(html, SELECTOR),
      },
    ],
  };
};

test.each([
  ["cas", "/cas"],
  ["/cas", "/cas"],
  ["cas/", "/cas"],
  ["/cas/", "/cas"],
  ["assets/cas", "/assets/cas"],
  ["/assets/cas/", "/assets/cas"],
  ["/", "/"],
])("config: cas.basePath %s を %s に正規化する", (basePath, expected) => {
  expect(site({ cas: { basePath } }).config.cas.basePath).toBe(expected);
});

test.each([
  null,
  42,
  "",
  " ",
  "./cas",
  "../cas",
  "/assets/./cas",
  "assets/../cas",
  "assets/%2e%2E/cas",
  "//host/cas",
  "https://example.com/cas",
  "/cas?x",
  "/cas#x",
  "/cas\\dir",
])("config: 不正な cas.basePath %j を拒否する", (basePath) => {
  expect(thrownBy(() => site({ cas: { basePath } }))).toMatchObject(
    configError(/cas\.basePath/),
  );
});

test.each([
  { path: "/assets/cas/{path}.cas.json" },
  { path: "/assets/cas/{path}.cas.json", basePath: "/assets/cas" },
])(
  "config: cas.path が残っていれば cas.basePath への移行を案内する (%j)",
  (cas) => {
    expect(thrownBy(() => site({ cas }))).toMatchObject(
      configError(/cas\.path.*cas\.basePath/),
    );
  },
);

test("config: cas の既定値と未対応項目の検証", () => {
  const config = parseCaConfig(
    { issuer: "dns:example.com", selectors: [{ selector: "a" }] },
    "/",
  );
  expect(config.cas).toStrictEqual({
    basePath: "/cas",
  });
  expect(
    thrownBy(() =>
      parseCaConfig(
        {
          issuer: "dns:example.com",
          selectors: [{ selector: "a" }],
          cas: { mode: "inline" },
        },
        "/",
      ),
    ),
  ).toMatchObject(configError(/cas\.mode/));
  expect(
    thrownBy(() =>
      parseCaConfig(
        {
          issuer: "dns:example.com",
          selectors: [{ selector: "a" }],
          renewWithinDays: 14,
        },
        "/",
      ),
    ),
  ).toMatchObject(configError(/renewWithinDays/));
});

test("sync: 期限が残っていれば内容一致は ok、期限切れと exp 無しは expired（書かない）", async () => {
  const s = site();
  s.writeHtml("news/a/index.html", ARTICLE);
  s.writeHtml(
    "news/b/index.html",
    ARTICLE.replace("/cas/a.cas.json", "/cas/b.cas.json"),
  );
  s.writeHtml(
    "news/c/index.html",
    ARTICLE.replace("/cas/a.cas.json", "/cas/c.cas.json"),
  );
  const a = matching(s.config, ARTICLE, expIn(10));
  s.upsertOwnCa({
    ...a,
    credentialSubject: { id: "urn:uuid:a", ...a.credentialSubject },
  });
  s.upsertOwnCa(
    matching(s.config, ARTICLE, expIn(-1), "/news/b"),
    "b.cas.json",
  );
  const { exp: _exp, ...withoutExp } = matching(
    s.config,
    ARTICLE,
    expIn(100),
    "/news/c",
  );
  writeFileSync(
    join(s.config.publicDir, "cas", "c.cas.json"),
    JSON.stringify([jwt({ issuer: ISSUER, ...withoutExp })]),
  );

  const checked = await sync(s.config, { check: true });
  expect(checked.pages.map((p) => [p.pathname, p.status])).toStrictEqual([
    ["/news/a", "ok"],
    ["/news/b", "expired"],
    ["/news/c", "expired"],
  ]);
  expect(checked.pages[1].expiresAt).toBeTruthy();
  expect(checked.pages[2].expiresAt).toBeUndefined();

  const beforeB = readFileSync(
    join(s.config.publicDir, "cas", "b.cas.json"),
    "utf-8",
  );
  const signed: UnsignedContentAttestation[] = [];
  await sync(s.config, {
    check: false,
    signer: honestSigner(signed),
  });
  expect(signed).toStrictEqual([]);
  expect(
    readFileSync(join(s.config.publicDir, "cas", "b.cas.json"), "utf-8"),
  ).toBe(beforeB);
});

test("renew: 期限切れと exp の無い CAS だけを再署名し、--all では全件", async () => {
  const s = site();
  inRoot(s.root);
  s.upsertOwnCa({ exp: expIn(-1) }, "a.cas.json");
  s.upsertOwnCa({ exp: expIn(100) }, "b.cas.json");
  s.upsertOwnCa({}, "c.cas.json");
  const casPath = (name: string) => join(s.config.publicDir, "cas", name);
  const cas = (name: string) => ({ path: casPath(name) });

  const notified: CasLocation[] = [];
  const report = await renew(s.config, {
    signer: honestSigner(),
    onRenewed: (location) => notified.push(location),
  });
  expect(report).toStrictEqual({
    renewed: [cas("a.cas.json"), cas("c.cas.json")],
    total: 3,
    all: false,
  });
  expect(notified).toStrictEqual(report.renewed);
  expect(payloadOf(readJwt(casPath("a.cas.json"))).renewed).toBeTruthy();
  expect(!payloadOf(readJwt(casPath("b.cas.json"))).renewed).toBeTruthy();

  expect(
    (
      await renew(s.config, {
        signer: honestSigner(),
        all: true,
      })
    ).renewed,
  ).toStrictEqual([cas("a.cas.json"), cas("b.cas.json"), cas("c.cas.json")]);
});

test.each([
  ["assets/cas", "/assets/cas/news.a.cas.json"],
  ["cas/", "/cas/news.a.cas.json"],
  ["/assets/cas", "/assets/cas/news.a.cas.json"],
  ["/assets/cas/", "/assets/cas/news.a.cas.json"],
  ["/", "/news.a.cas.json"],
])(
  "inject と sync: cas.basePath %s に CAS を生成する",
  async (basePath, src) => {
    const s = site({ cas: { basePath } });
    const file = s.writeHtml("news/a/index.html", BARE);
    await inject(s.config, { check: false });
    expect(readFileSync(file, "utf-8")).toContain(`src="${src}"`);
    await sync(s.config, { check: false, signer: honestSigner() });
    expect(payloadOf(readJwt(join(s.config.publicDir, src))).issuer).toBe(
      ISSUER,
    );
  },
);

test("inject: CAS の script タグを </head> の前に足し、他のバイト列は変えない", async () => {
  const s = site();
  const a = s.writeHtml("news/a/index.html", BARE);
  s.writeHtml("preview-news/index.html", BARE);
  const noSelector = BARE.replace(/<article>.*<\/article>/, "<p>本文なし</p>");
  const plain = s.writeHtml("plain/index.html", noSelector);

  const checked = await inject(s.config, { check: true });
  expect(checked.injected).toStrictEqual(["/news/a"]);
  expect(readFileSync(a, "utf-8")).toBe(BARE);

  await inject(s.config, { check: false });
  const tag =
    '<script type="application/ca-set+json" src="/cas/news.a.cas.json"></script>';
  const injected = readFileSync(a, "utf-8");
  expect(injected).toBe(BARE.replace("</head>", `${tag}</head>`));
  expect(readFileSync(plain, "utf-8")).toBe(noSelector);

  const again = await inject(s.config, { check: false });
  expect(again.injected).toStrictEqual([]);
  expect(readFileSync(a, "utf-8")).toBe(injected);
});

test("inject: 外部リソースを取得せず、既存の integrity 属性も変更しない", async () => {
  const s = site({ externalResources: [{ selector: "img" }] });
  const html = page(
    `${ARTICLE_BODY}<img src="missing.png"><img src="other.png" integrity="sha256-old">`,
    "",
    false,
  );
  const file = s.writeHtml("news/a/index.html", html);
  const report = await inject(s.config, { check: false });
  expect(report).toEqual({ injected: ["/news/a"], problems: [] });
  expect(readFileSync(file, "utf-8")).toBe(
    html.replace(
      "</head>",
      '<script type="application/ca-set+json" src="/cas/news.a.cas.json"></script></head>',
    ),
  );
});

test("inject: </head> を省いた HTML、BOM 付き、head も body も省いた HTML にも入れ、sync が見つける", async () => {
  const s = site();
  const body = `<article><h1 itemprop="headline">見出し</h1><div itemprop="articleBody">本文</div></article>`;
  const head = `<title>記事</title><meta name="description" content="説明">`;
  const tag =
    '<script type="application/ca-set+json" src="/cas/{name}.cas.json"></script>';
  const pages = {
    "no-head-end": {
      html: `<html lang="ja"><head>${head}<body>${body}</body></html>`,
      expected: (t: string) =>
        `<html lang="ja"><head>${head}${t}<body>${body}</body></html>`,
    },
    bom: {
      html: `\uFEFF<html lang="ja"><head>${head}</head><body>${body}</body></html>`,
      expected: (t: string) =>
        `\uFEFF<html lang="ja"><head>${head}${t}</head><body>${body}</body></html>`,
    },
    "no-tags": {
      html: `<!doctype html>${head}${body}`,
      expected: (t: string) => `<!doctype html>${head}${t}${body}`,
    },
  };
  for (const [name, { html }] of Object.entries(pages)) {
    s.writeHtml(`${name}/index.html`, html);
  }

  const report = await inject(s.config, { check: false });

  expect(report.problems).toStrictEqual([]);
  for (const [name, { expected }] of Object.entries(pages)) {
    expect(
      readFileSync(join(s.config.distDir, name, "index.html"), "utf-8"),
    ).toBe(expected(tag.replace("{name}", name)));
  }
  expect(
    (await sync(s.config, { check: true })).pages.map((p) => [
      p.pathname,
      p.status,
    ]),
  ).toStrictEqual([
    ["/bom", "missing"],
    ["/no-head-end", "missing"],
    ["/no-tags", "missing"],
  ]);
});

test("page: 日付を秒とタイムゾーン付きの日時にそろえ、タイムゾーンの無い日時は CA を作れない", () => {
  const { config } = site();
  const published = (value: string) =>
    build(
      config,
      page(
        `<div itemprop="articleBody">本文</div>`,
        `<meta property="article:published_time" content="${value}">`,
      ),
    ).credentialSubject.datePublished;

  expect(published("2024-06-07Z")).toBe("2024-06-07T00:00:00Z");
  expect(published("2025-05-07")).toBe("2025-05-07T00:00:00Z");
  expect(published("2026-01-01T09:00+09:00")).toBe("2026-01-01T09:00:00+09:00");
  expect(published("2025-11-11T15:00:00.000Z")).toBe(
    "2025-11-11T15:00:00.000Z",
  );
  expect(() => published("2026-01-01T09:00:00")).toThrow(/time zone/);
  expect(() => published("1月1日")).toThrow(/time zone/);
});

test("sync: 本文が同じでも CA の項目が今のページとずれていれば drifted として作り直す", async () => {
  const s = site();
  s.writeHtml("news/a/index.html", ARTICLE);
  const current = matching(s.config, ARTICLE, expIn(300));
  s.upsertOwnCa({
    ...current,
    credentialSubject: {
      ...current.credentialSubject,
      datePublished: "2026-01-01Z",
    },
    allowedUrl: [
      current.allowedUrl,
      "https://preview.example.com/news/a(/?)",
    ].flat(),
  });

  const checked = await sync(s.config, { check: true });
  expect(checked.pages.map((p) => [p.status, p.drift])).toStrictEqual([
    ["drifted", ["datePublished", "allowedUrl"]],
  ]);

  await sync(s.config, { check: false, signer: honestSigner() });
  expect(
    (await sync(s.config, { check: true })).pages.map((p) => p.status),
  ).toStrictEqual(["ok"]);
});

test("sync と renew: CAS に他の発行者の CA があれば残し、自分の CA だけを差し替えるか足す", async () => {
  const s = site();
  inRoot(s.root);
  s.writeHtml("news/a/index.html", ARTICLE);
  s.writeHtml(
    "news/b/index.html",
    ARTICLE.replace("/cas/a.cas.json", "/cas/b.cas.json"),
  );
  const foreign = jwt({ issuer: "dns:ads.example", exp: expIn(1) });
  const ownExp = expIn(10);
  const own = jwt({
    issuer: ISSUER,
    ...matching(s.config, ARTICLE, ownExp),
  });
  mkdirSync(dirname(s.casFile), { recursive: true });
  writeFileSync(
    s.casFile,
    JSON.stringify([foreign, { attestation: own, main: true }]),
  );
  writeFileSync(
    join(s.config.publicDir, "cas", "b.cas.json"),
    JSON.stringify([foreign]),
  );

  const checked = await sync(s.config, { check: true });
  expect(checked.pages.map((p) => [p.pathname, p.status])).toStrictEqual([
    ["/news/a", "ok"],
    ["/news/b", "missing"],
  ]);

  await sync(s.config, { check: false, signer: honestSigner() });
  const a = JSON.parse(readFileSync(s.casFile, "utf-8"));
  expect(a.length).toBe(2);
  expect(a[0]).toBe(foreign);
  expect(a[1].main).toBe(true);
  expect(payloadOf(a[1].attestation).exp).toBe(ownExp);
  const b = JSON.parse(
    readFileSync(join(s.config.publicDir, "cas", "b.cas.json"), "utf-8"),
  );
  expect(b[0]).toBe(foreign);
  expect(payloadOf(b[1]).issuer).toBe(ISSUER);

  await renew(s.config, { signer: honestSigner(), all: true });
  const renewed = JSON.parse(readFileSync(s.casFile, "utf-8"));
  expect(renewed[0]).toBe(foreign);
  expect(payloadOf(renewed[1].attestation).renewed).toBeTruthy();
});

test("sync と inject: 他オリジンの CAS の script は使わず、自分の CA を含む script を選ぶ", async () => {
  const s = site();
  const foreignTag =
    '<script type="application/ca-set+json" src="https://ads.example/cas.json"></script>';
  s.writeHtml(
    "news/a/index.html",
    ARTICLE.replace("<title>", `${foreignTag}<title>`),
  );
  const onlyForeign = s.writeHtml(
    "news/b/index.html",
    BARE.replace("</head>", `${foreignTag}</head>`),
  );

  const injected = await inject(s.config, { check: false });
  expect(injected.injected).toStrictEqual(["/news/b"]);
  expect(readFileSync(onlyForeign, "utf-8")).toMatch(/news\.b\.cas\.json/);

  const report = await sync(s.config, { check: true });
  expect(report.pages.map((p) => [p.pathname, p.cas])).toStrictEqual([
    ["/news/a", { path: s.casFile }],
    [
      "/news/b",
      {
        path: join(s.config.publicDir, "cas", "news.b.cas.json"),
      },
    ],
  ]);
});

test("sync: 非推奨の application/cas+json を使うページを警告する", async () => {
  const s = site();
  s.writeHtml(
    "news/a/index.html",
    ARTICLE.replace("application/ca-set+json", "application/cas+json"),
  );
  const report = await sync(s.config, { check: true });

  expect(report.pages[0].deprecatedType).toBe(true);
});

test("config: origins は https のオリジンだけ。http は localhost だけ許す", () => {
  const origins = (values: string[]) =>
    parseCaConfig(
      { issuer: ISSUER, selectors: [{ selector: "a" }], origins: values },
      "/",
    ).origins;

  expect(
    origins([
      "https://example.com/",
      "http://localhost:4321",
      "http://127.0.0.1",
    ]),
  ).toStrictEqual([
    "https://example.com",
    "http://localhost:4321",
    "http://127.0.0.1",
  ]);
  expect(thrownBy(() => origins(["http://example.com"]))).toMatchObject(
    configError(/https/),
  );
  expect(thrownBy(() => origins(["https://example.com/news"]))).toMatchObject(
    configError(/without a path/),
  );
  expect(thrownBy(() => origins(["example.com"]))).toMatchObject(
    configError(/not a URL/),
  );
});

test("sync と renew: 参照型の CAS は publicDir と、ビルド済みの distDir の両方に書く", async () => {
  const s = site();
  inRoot(s.root);
  s.writeHtml("news/a/index.html", ARTICLE);
  const deployed = join(s.config.distDir, "cas", "a.cas.json");

  await sync(s.config, { check: false, signer: honestSigner() });
  expect(readFileSync(deployed, "utf-8")).toBe(
    readFileSync(s.casFile, "utf-8"),
  );

  await renew(s.config, { signer: honestSigner(), all: true });
  expect(payloadOf(readJwt(deployed)).renewed).toBeTruthy();
  expect(readFileSync(deployed, "utf-8")).toBe(
    readFileSync(s.casFile, "utf-8"),
  );
});

test("sync: distDir 側のコピーが publicDir と違うか無ければ、--check で報告し、sync で写し直す", async () => {
  const s = site();
  inRoot(s.root);
  s.writeHtml("news/a/index.html", ARTICLE);
  const deployed = join(s.config.distDir, "cas", "a.cas.json");
  await sync(s.config, { check: false, signer: honestSigner() });
  const published = readFileSync(s.casFile, "utf-8");
  const expected = [{ from: s.casFile, to: deployed }];

  writeFileSync(deployed, "[]\n");
  const checked = await sync(s.config, { check: true });
  expect(checked.staleCopies).toStrictEqual(expected);
  expect(checked.pages.map((page) => page.status)).toStrictEqual(["ok"]);
  expect(readFileSync(deployed, "utf-8")).toBe("[]\n");

  rmSync(deployed);
  expect((await sync(s.config, { check: true })).staleCopies).toStrictEqual(
    expected,
  );

  const refreshed = await sync(s.config, {
    check: false,
    signer: honestSigner(),
  });
  expect(readFileSync(deployed, "utf-8")).toBe(published);
  expect(refreshed.copied).toStrictEqual([deployed]);
  expect(refreshed.issued).toStrictEqual([]);
  expect((await sync(s.config, { check: true })).staleCopies).toStrictEqual([]);
});

test.each(["selectors", "externalResources"])(
  "config: %s は selector と path だけを受け付ける",
  (key) => {
    const parse = (rule: unknown) =>
      parseCaConfig(
        {
          issuer: ISSUER,
          selectors: [{ selector: SELECTOR }],
          [key]: [rule],
        },
        "/tmp",
      );
    for (const rule of [
      null,
      {},
      { selector: "" },
      { selector: "  " },
      { selector: "#hero", path: "" },
      { selector: "#hero", path: 1 },
    ]) {
      expect(() => parse(rule)).toThrow(key);
    }
    for (const option of [
      { match: "^/news/" },
      { by: "integrity" },
      { identifyBy: "cssSelector" },
      { identifyBy: "integrity" },
      { identfyBy: "integrity" },
    ]) {
      expect(() => parse({ selector: "#hero", ...option })).toThrow(
        Object.keys(option)[0],
      );
    }
  },
);

test("sync: picture・srcset・video・audio・track のハッシュをセレクターごとにまとめる", async () => {
  const s = site({
    externalResources: [{ selector: ".res" }, { selector: ".res" }],
  });
  const hash = (data: string) =>
    `sha256-${createHash("sha256").update(data).digest("base64")}`;
  const files: Record<string, string> = {
    "a.png": "a",
    "b.png": "b",
    "v.mp4": "v",
    "au.ogg": "au",
    "sub.vtt": "sub",
  };
  for (const [name, body] of Object.entries(files)) {
    s.writeHtml(`news/a/${name}`, body);
  }
  const html = page(`${ARTICLE_BODY}
    <picture class="res"><source srcset="a.png 1x"><img src="b.png"></picture>
    <img class="res" srcset="a.png 1x, b.png 2x">
    <video class="res" poster="a.png"><source src="v.mp4"></video>
    <audio class="res"><source src="au.ogg"></audio>
    <track class="res" src="sub.vtt">
    <script class="res" src="missing.js"></script>
    <img id="other" src="missing.png">`);
  s.writeHtml("news/a/index.html", html);
  const signed: UnsignedContentAttestation[] = [];
  await sync(s.config, { check: false, signer: honestSigner(signed) });
  expect(signed[0].target.slice(1)).toEqual([
    {
      type: "ExternalResourceTargetIntegrity",
      cssSelector: ".res",
      integrity: Object.values(files).map(hash).sort().join(" "),
    },
  ]);
});

test.each([undefined, []])(
  "externalResources が %j の場合は属性を更新せず、既存 CA の外部リソースも引き継がない",
  async (externalResources) => {
    const s = site({ externalResources });
    const html = page(`${ARTICLE_BODY}
      <img id="hero" class="target-integrity" src="hero.png" integrity="sha256-old">`);
    const file = s.writeHtml("news/a/index.html", html);
    s.upsertOwnCa({
      target: [
        {
          type: "TextTargetIntegrity",
          cssSelector: SELECTOR,
          integrity: textIntegrity(html, SELECTOR),
        },
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: "#hero",
          integrity: "sha256-old",
        },
      ],
    });

    const report = await inject(s.config, { check: false });
    expect(report.problems).toEqual([]);
    expect(readFileSync(file, "utf-8")).toBe(html);

    const signed: UnsignedContentAttestation[] = [];
    await sync(s.config, { check: false, signer: honestSigner(signed) });
    expect(signed[0].target).toMatchObject([{ type: "TextTargetIntegrity" }]);
    expect((await sync(s.config, { check: true })).pages[0].status).toBe("ok");
  },
);

test("inject と sync: 本文・画像に共通の path glob を適用し、exclude を優先する", async () => {
  const s = site({
    selectors: [{ path: "/news/**", selector: "article" }],
    externalResources: [{ path: "/news/**", selector: "article img" }],
    exclude: ["/news/drafts/**"],
  });
  const html = BARE.replace("</article>", '<img src="photo.png"></article>');
  s.writeHtml("news/2026/a/index.html", html);
  s.writeHtml("news/2026/a/photo.png", "photo");
  s.writeHtml("news/index.html", html);
  s.writeHtml("other/a/index.html", html);
  s.writeHtml("news/drafts/a/index.html", html);
  s.writeHtml("news/drafts/b/index.html", ARTICLE);
  expect((await inject(s.config, { check: false })).injected).toEqual([
    "/news/2026/a",
  ]);

  const signed: UnsignedContentAttestation[] = [];
  await sync(s.config, { check: false, signer: honestSigner(signed) });
  expect(signed).toHaveLength(1);
  expect(signed[0].target).toMatchObject([
    { type: "TextTargetIntegrity", cssSelector: "article" },
    { type: "ExternalResourceTargetIntegrity", cssSelector: "article img" },
  ]);
});

test("sync: path に一致するルールだけを適用し、ルール削除時に再署名する", async () => {
  const s = site({
    externalResources: [
      { path: "/news/**", selector: "#hero" },
      { path: "/other/**", selector: "#other" },
      { selector: ".ext" },
    ],
  });
  s.writeHtml("news/a/hero.png", "hero");
  s.writeHtml("news/a/ext.png", "ext");
  s.writeHtml(
    "news/a/index.html",
    page(`${ARTICLE_BODY}
    <img id="hero" src="hero.png"><img id="other" src="missing.png">
    <img class="ext" src="ext.png" integrity="sha256-old">`),
  );

  const signed: UnsignedContentAttestation[] = [];
  await sync(s.config, { check: false, signer: honestSigner(signed) });
  expect(signed[0].target.slice(1).map((t) => t.cssSelector)).toEqual([
    "#hero",
    ".ext",
  ]);
  expect((await sync(s.config, { check: true })).pages[0].status).toBe("ok");

  const removedRule = {
    ...s.config,
    externalResources: [{ selector: ".ext" }],
  };
  expect((await sync(removedRule, { check: true })).pages[0]).toMatchObject({
    status: "drifted",
    drift: ["target"],
  });
  await sync(removedRule, { check: false, signer: honestSigner(signed) });
  expect(signed[1].target.slice(1)).toMatchObject([{ cssSelector: ".ext" }]);
  expect((await sync(removedRule, { check: true })).pages[0].status).toBe("ok");
});

test.each([true, false])(
  "sync: cssSelector のない既存 target を設定に従って移行する（設定あり: %s）",
  async (enabled) => {
    const s = site(
      enabled ? { externalResources: [{ selector: "#hero" }] } : {},
    );
    const integrity = `sha256-${createHash("sha256").update("hero").digest("base64")}`;
    const html = page(
      `${ARTICLE_BODY}<img id="hero" src="hero.png" integrity="${integrity}">`,
    );
    s.writeHtml("news/a/index.html", html);
    s.writeHtml("news/a/hero.png", "hero");
    const previous = matching(s.config, html, expIn(10));
    const legacy = { type: "ExternalResourceTargetIntegrity", integrity };
    s.upsertOwnCa({ ...previous, target: [...previous.target, legacy] });

    expect((await sync(s.config, { check: true })).pages[0]).toMatchObject({
      status: "drifted",
      drift: ["target"],
    });
    const signed: UnsignedContentAttestation[] = [];
    await sync(s.config, { check: false, signer: honestSigner(signed) });
    expect(signed[0].target.slice(1)).toEqual(
      enabled ? [{ ...legacy, cssSelector: "#hero" }] : [],
    );
    expect((await sync(s.config, { check: true })).pages[0].status).toBe("ok");
  },
);

test("signCaFile: 相対 URL の外部リソースを含む CA で pageUrl が無いと署名前に CA_VALIDATION で失敗する", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ca-sign-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const html = page(`${ARTICLE_BODY}<img id="hero" src="/hero.png">`);
  writeFileSync(join(dir, "index.html"), html);
  const ucaPath = join(dir, "uca.json");
  const outPath = join(dir, "out.cas.json");
  const heroHash = `sha256-${createHash("sha256").update("hero").digest("base64")}`;
  writeFileSync(
    ucaPath,
    JSON.stringify({
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://originator-profile.org/ns/credentials/v1",
        "https://originator-profile.org/ns/cip/v1",
        { "@language": "ja" },
      ],
      type: ["VerifiableCredential", "ContentAttestation"],
      issuer: ISSUER,
      credentialSubject: {
        id: "urn:uuid:00000000-0000-4000-8000-000000000001",
        type: "Article",
        headline: "記事",
      },
      allowedUrl: ["https://example.com/*"],
      target: [
        {
          type: "TextTargetIntegrity",
          cssSelector: SELECTOR,
          content: "index.html",
        },
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: "#hero",
          integrity: heroHash,
        },
      ],
    }),
  );

  const signed: UnsignedContentAttestation[] = [];
  await expect(
    signCaFile({
      input: ucaPath,
      out: outPath,
      root: dir,
      signer: honestSigner(signed),
    }),
  ).rejects.toMatchObject({
    name: "CaClientError",
    code: CaClientErrorCode.Validation,
  });
  expect(signed).toHaveLength(0);
  expect(existsSync(outPath)).toBe(false);

  await signCaFile({
    input: ucaPath,
    out: outPath,
    root: dir,
    pageUrl: "https://example.com/news/a/",
    readResource: async () => new Response("hero").arrayBuffer(),
    signer: honestSigner(signed),
  });
  expect(signed).toHaveLength(1);
  expect(existsSync(outPath)).toBe(true);
});

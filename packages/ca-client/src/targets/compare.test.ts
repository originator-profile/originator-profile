import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { CaClientErrorCode } from "../errors.ts";
import { compareTargets } from "./compare.ts";
import { extractTargetsFromHtml } from "./html.ts";

const extractTextIntegrity = async (
  html: string,
  cssSelector: string,
): Promise<string> => {
  const targets = await extractTargetsFromHtml(html, {
    textSelectors: [cssSelector],
    externalSelectors: [":not(*)"],
  });
  const integrity = targets[0]?.integrity;
  if (integrity === undefined) {
    throw new Error("expected at least one extracted target");
  }
  return integrity;
};

const jwtOf = (target: Array<Record<string, string>>) => {
  const b64u = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${b64u({ alg: "none", typ: "JWT" })}.${b64u({ target })}.signature`;
};

test("compareTargets: returns ok when CA targets match the current HTML", async () => {
  const html = `
    <article>
      <h1 itemprop="headline">About</h1>
      <div itemprop="articleBody">Same body</div>
    </article>
  `;
  const cssSelector =
    "article [itemprop='headline'], article [itemprop='articleBody']";
  const integrity = await extractTextIntegrity(html, cssSelector);

  await expect(
    compareTargets({
      html,
      jwt: jwtOf([{ type: "TextTargetIntegrity", cssSelector, integrity }]),
    }),
  ).resolves.toEqual({ status: "ok" });
});

test("compareTargets: recomputes with the CA-recorded selector, not CIP defaults", async () => {
  const html = `
    <main>
      <h1 itemprop="headline">News</h1>
      <div itemprop="articleBody">List body</div>
    </main>
  `;
  const integrity = await extractTextIntegrity(html, "main");

  await expect(
    compareTargets({
      html,
      jwt: jwtOf([
        { type: "TextTargetIntegrity", cssSelector: "main", integrity },
      ]),
    }),
  ).resolves.toEqual({ status: "ok" });
});

test("compareTargets: matches when selectors include :nth-child", async () => {
  const html = `
    <article>
      <p>First</p>
      <p>Second</p>
    </article>
  `;
  const firstSelector = "article p:nth-child(1)";
  const secondSelector = "article p:nth-child(2)";

  await expect(
    compareTargets({
      html,
      jwt: jwtOf([
        {
          type: "TextTargetIntegrity",
          cssSelector: secondSelector,
          integrity: await extractTextIntegrity(html, secondSelector),
        },
        {
          type: "TextTargetIntegrity",
          cssSelector: firstSelector,
          integrity: await extractTextIntegrity(html, firstSelector),
        },
      ]),
    }),
  ).resolves.toEqual({ status: "ok" });
});

test("compareTargets: returns drifted with current and expected when a text target has drifted", async () => {
  const html = `
    <article>
      <h1 itemprop="headline">Privacy</h1>
      <div itemprop="articleBody">Updated body</div>
    </article>
  `;
  const cssSelector =
    "article [itemprop='headline'], article [itemprop='articleBody']";
  const integrity = await extractTextIntegrity(html, cssSelector);

  await expect(
    compareTargets({
      html,
      jwt: jwtOf([
        { type: "TextTargetIntegrity", cssSelector, integrity: "sha256-stale" },
      ]),
    }),
  ).resolves.toEqual({
    status: "drifted",
    current: [{ type: "TextTargetIntegrity", cssSelector, integrity }],
    expected: [
      { type: "TextTargetIntegrity", cssSelector, integrity: "sha256-stale" },
    ],
  });
});

test("compareTargets: returns drifted when .target-integrity values differ", async () => {
  const html = `
    <article>
      <div itemprop="articleBody">
        <img class="target-integrity" integrity="sha256-new" src="/test.png" />
      </div>
    </article>
  `;
  const cssSelector = "article [itemprop='articleBody']";
  const integrity = await extractTextIntegrity(html, cssSelector);

  await expect(
    compareTargets({
      html,
      jwt: jwtOf([
        { type: "TextTargetIntegrity", cssSelector, integrity },
        { type: "ExternalResourceTargetIntegrity", integrity: "sha256-old" },
      ]),
    }),
  ).resolves.toMatchObject({ status: "drifted" });
});

const sri = (value: string, algorithm = "sha256") =>
  `${algorithm}-${createHash(algorithm).update(value).digest("base64")}`;

test("compareTargets: verifies selectorless external resource by integrity attribute and actual bytes", async () => {
  const html = `
    <main>Body</main>
    <img class="op-resource" integrity="${sri("/a.png")}" src="/a.png" />
  `;
  const integrity = await extractTextIntegrity(html, "main");

  await expect(
    compareTargets({
      html,
      pageUrl: "https://example.com/",
      readResource: async (url) =>
        new Response(new URL(url).pathname).arrayBuffer(),
      jwt: jwtOf([
        { type: "TextTargetIntegrity", cssSelector: "main", integrity },
        {
          type: "ExternalResourceTargetIntegrity",
          integrity: sri("/a.png"),
        },
      ]),
    }),
  ).resolves.toEqual({ status: "ok" });

  await expect(
    compareTargets({
      html,
      pageUrl: "https://example.com/",
      readResource: async () => new Response("tampered").arrayBuffer(),
      jwt: jwtOf([
        { type: "TextTargetIntegrity", cssSelector: "main", integrity },
        {
          type: "ExternalResourceTargetIntegrity",
          integrity: sri("/a.png"),
        },
      ]),
    }),
  ).resolves.toMatchObject({ status: "drifted" });
});

test("compareTargets: verifies every recorded external selector from the resource bytes", async () => {
  const html = `
    <main>Body</main>
    <base href="../assets/">
    <picture class="img-hero">
      <source srcset="hero.avif">
      <img src="hero.png" />
    </picture>
    <img class="img-sidebar target-integrity" integrity="sha256-ignored" src="side.png" />
    <script class="img-sidebar" src="ignored.js"></script>
  `;
  const integrity = await extractTextIntegrity(html, "main");
  const requested: string[] = [];

  await expect(
    compareTargets({
      html,
      pageUrl: "https://example.com/news/a/",
      readResource: async (url) => {
        requested.push(url);
        return new Response(new URL(url).pathname).arrayBuffer();
      },
      jwt: jwtOf([
        { type: "TextTargetIntegrity", cssSelector: "main", integrity },
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: ".img-hero",
          integrity: [
            sri("/news/assets/hero.avif", "sha384"),
            sri("/news/assets/hero.png", "sha384"),
          ].join(" "),
        },
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: ".img-sidebar",
          integrity: sri("/news/assets/side.png"),
        },
      ]),
    }),
  ).resolves.toEqual({ status: "ok" });
  expect(requested.sort()).toEqual([
    "https://example.com/news/assets/hero.avif",
    "https://example.com/news/assets/hero.png",
    "https://example.com/news/assets/side.png",
  ]);
});

test("compareTargets: verifies img srcset (commas, w/x descriptors, srcset-only) and img inside picture", async () => {
  const html = `
    <img id="srcset-only" srcset="/a,1.png 1x, /b,2.png 200w, /c.png" />
    <picture>
      <source srcset="/pic-1.webp 1x, /pic-2.webp 2x" />
      <img id="pic-img" src="/pic.jpg" />
    </picture>
  `;
  const requested: string[] = [];
  await expect(
    compareTargets({
      html,
      pageUrl: "https://example.com/",
      readResource: async (url) => {
        const { pathname } = new URL(url);
        requested.push(pathname);
        return new Response(pathname).arrayBuffer();
      },
      jwt: jwtOf([
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: "#srcset-only",
          integrity: ["/a,1.png", "/b,2.png", "/c.png"]
            .map((p) => sri(p))
            .join(" "),
        },
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: "#pic-img",
          integrity: ["/pic.jpg", "/pic-1.webp", "/pic-2.webp"]
            .map((p) => sri(p))
            .join(" "),
        },
      ]),
    }),
  ).resolves.toEqual({ status: "ok" });
  expect(requested.sort()).toEqual([
    "/a,1.png",
    "/b,2.png",
    "/c.png",
    "/pic-1.webp",
    "/pic-2.webp",
    "/pic.jpg",
  ]);
});

test("compareTargets: verifies video/audio child source elements and excludes poster and picture source", async () => {
  const html = `
    <video id="v" poster="/poster.png">
      <source src="/v1.mp4" />
      <source src="/v2.webm" />
    </video>
    <audio id="a">
      <source src="/a1.ogg" />
    </audio>
    <picture>
      <source id="pic-source" srcset="/pic.webp" />
      <img src="/pic.jpg" />
    </picture>
  `;
  const requested: string[] = [];
  await expect(
    compareTargets({
      html,
      pageUrl: "https://example.com/",
      readResource: async (url) => {
        const { pathname } = new URL(url);
        requested.push(pathname);
        return new Response(pathname).arrayBuffer();
      },
      jwt: jwtOf([
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: "#v",
          integrity: ["/v1.mp4", "/v2.webm"].map((p) => sri(p)).join(" "),
        },
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: "#a",
          integrity: sri("/a1.ogg"),
        },
      ]),
    }),
  ).resolves.toEqual({ status: "ok" });
  expect(requested.sort()).toEqual(["/a1.ogg", "/v1.mp4", "/v2.webm"]);

  await expect(
    compareTargets({
      html,
      pageUrl: "https://example.com/",
      readResource: async () => new Response("x").arrayBuffer(),
      jwt: jwtOf([
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: "#pic-source",
          integrity: sri("/pic.webp"),
        },
      ]),
    }),
  ).resolves.toMatchObject({ status: "drifted" });
});

test("compareTargets: excludes non-target elements (script, link, a, iframe, SVG) and unsupported algorithms", async () => {
  const html = `
    <script class="non-target" src="/a.js"></script>
    <link class="non-target" href="/a.css" rel="stylesheet" />
    <a class="non-target" href="/a.html">link</a>
    <iframe class="non-target" src="/a.html"></iframe>
    <svg><image class="non-target" href="/a.png" /></svg>
    <img id="ok" src="/ok.png" />
  `;
  const requested: string[] = [];
  await expect(
    compareTargets({
      html,
      pageUrl: "https://example.com/",
      readResource: async (url) => {
        requested.push(url);
        return new Response("x").arrayBuffer();
      },
      jwt: jwtOf([
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: ".non-target",
          integrity: sri("x"),
        },
      ]),
    }),
  ).resolves.toMatchObject({ status: "drifted" });
  expect(requested).toEqual([]);

  await expect(
    compareTargets({
      html,
      pageUrl: "https://example.com/",
      readResource: async () => new Response("x").arrayBuffer(),
      jwt: jwtOf([
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: "#ok",
          integrity: "md5-unsupported",
        },
      ]),
    }),
  ).resolves.toMatchObject({ status: "drifted" });
});

test("compareTargets: every matched image must match a strongest SRI hash", async () => {
  const options = {
    jwt: jwtOf([
      {
        type: "ExternalResourceTargetIntegrity",
        cssSelector: ".logo",
        integrity: [sri("a", "sha512"), sri("b", "sha512"), sri("c")].join(" "),
      },
    ]),
    pageUrl: "https://example.com/",
    readResource: async (url: string) =>
      new Response(new URL(url).pathname.slice(1)).arrayBuffer(),
  };
  const html = '<img class="logo" src="/a"><img class="logo" src="/b">';
  await expect(compareTargets({ ...options, html })).resolves.toEqual({
    status: "ok",
  });
  await expect(
    compareTargets({ ...options, html: html.replace("/b", "/c") }),
  ).resolves.toMatchObject({ status: "drifted" });
});

test("compareTargets: verifies media, their source elements, and text tracks", async () => {
  const html = `
    <video class="resource" src="/movie.mp4" poster="/poster.png">
      <source class="resource" src="/alternative.webm">
      <track class="resource" src="/captions.vtt">
    </video>
    <audio class="resource" src="/audio.ogg">
      <source class="resource" src="/alternative.mp3">
    </audio>
  `;
  const paths = [
    "/movie.mp4",
    "/alternative.webm",
    "/captions.vtt",
    "/audio.ogg",
    "/alternative.mp3",
  ];
  const requested: string[] = [];
  await expect(
    compareTargets({
      html,
      pageUrl: "https://example.com/",
      jwt: jwtOf([
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: ".resource",
          integrity: paths.map((path) => sri(path)).join(" "),
        },
      ]),
      readResource: async (url) => {
        const { pathname } = new URL(url);
        requested.push(pathname);
        return new Response(pathname).arrayBuffer();
      },
    }),
  ).resolves.toEqual({ status: "ok" });
  expect(requested.sort()).toEqual(paths.sort());
});

test("compareTargets: matches a selectorless target by its complete integrity attribute", async () => {
  const integrity = `${sri("image")}  ${sri("other")}`;
  const html = `<img src="/a" integrity="${integrity}"><img id="hero" src="/b">`;
  const options = {
    jwt: jwtOf([
      { type: "ExternalResourceTargetIntegrity", integrity },
      {
        type: "ExternalResourceTargetIntegrity",
        cssSelector: "#hero",
        integrity: sri("image"),
      },
    ]),
    pageUrl: "https://example.com/",
    readResource: () => new Response("image").arrayBuffer(),
  };
  await expect(compareTargets({ ...options, html })).resolves.toEqual({
    status: "ok",
  });
  await expect(
    compareTargets({
      ...options,
      html: html.replace("  ", " "),
    }),
  ).resolves.toMatchObject({ status: "drifted" });
});

test.each(["[", ".missing", ".unsupported"])(
  "compareTargets: treats %s as external resource drift",
  async (cssSelector) => {
    const requested: string[] = [];
    await expect(
      compareTargets({
        html: '<script class="unsupported" src="/skip"></script><img class="failed" src="/failed">',
        pageUrl: "https://example.com/",
        jwt: jwtOf([
          {
            type: "ExternalResourceTargetIntegrity",
            cssSelector,
            integrity: sri("image"),
          },
        ]),
        readResource: async (url) => {
          requested.push(url);
          throw new Error("failed to fetch");
        },
      }),
    ).resolves.toMatchObject({ status: "drifted" });
    expect(requested).toEqual([]);
  },
);

test("compareTargets: propagates readResource errors instead of returning drifted", async () => {
  await expect(
    compareTargets({
      html: '<img class="failed" src="/failed">',
      pageUrl: "https://example.com/",
      jwt: jwtOf([
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: ".failed",
          integrity: sri("image"),
        },
      ]),
      readResource: async () => {
        throw new Error("failed to fetch");
      },
    }),
  ).rejects.toThrow("failed to fetch");
});

test("compareTargets: throws CaClientError(CA_HTTP) when default fetchResource receives HTTP 503", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("unavailable", { status: 503 });
  try {
    await expect(
      compareTargets({
        html: '<img id="hero" src="https://example.com/hero.png">',
        jwt: jwtOf([
          {
            type: "ExternalResourceTargetIntegrity",
            cssSelector: "#hero",
            integrity: sri("image"),
          },
        ]),
      }),
    ).rejects.toMatchObject({
      name: "CaClientError",
      code: CaClientErrorCode.Http,
      status: 503,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("compareTargets: returns drifted when any matched external target element has no resource URL", async () => {
  await expect(
    compareTargets({
      html: '<img class="logo" src="/logo.png"><img class="logo" src="">',
      pageUrl: "https://example.com/",
      jwt: jwtOf([
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: ".logo",
          integrity: sri("logo"),
        },
      ]),
      readResource: async () => new Response("logo").arrayBuffer(),
    }),
  ).resolves.toMatchObject({ status: "drifted" });
});

test("compareTargets: throws CaClientError(CA_VALIDATION) when relative external URL lacks pageUrl", async () => {
  await expect(
    compareTargets({
      html: '<img id="hero" src="/hero.png">',
      jwt: jwtOf([
        {
          type: "ExternalResourceTargetIntegrity",
          cssSelector: "#hero",
          integrity: sri("image"),
        },
      ]),
    }),
  ).rejects.toMatchObject({
    name: "CaClientError",
    code: CaClientErrorCode.Validation,
  });
});

test("compareTargets: returns html_no_targets when the current HTML has no targets", async () => {
  await expect(
    compareTargets({
      html: `<article>body only, without itemprop</article>`,
      jwt: jwtOf([
        {
          type: "TextTargetIntegrity",
          cssSelector: "main",
          integrity: "sha256-xxx",
        },
      ]),
    }),
  ).resolves.toEqual({ status: "html_no_targets" });
});

test("compareTargets: falls back to the textSelector option when the CA has no cssSelector", async () => {
  const html = `<main>Main text</main>`;
  const jwt = jwtOf([
    {
      type: "TextTargetIntegrity",
      integrity: await extractTextIntegrity(html, "main"),
    },
  ]);

  await expect(compareTargets({ html, jwt })).resolves.toEqual({
    status: "html_no_targets",
  });
  await expect(
    compareTargets({ html, jwt, textSelector: "main" }),
  ).resolves.toEqual({ status: "ok" });
});

test("compareTargets: rejects a JWT that cannot be decoded", async () => {
  await expect(
    compareTargets({ html: "<main>x</main>", jwt: "not-a-jwt" }),
  ).rejects.toMatchObject({
    name: "CaClientError",
    code: CaClientErrorCode.Validation,
  });
});

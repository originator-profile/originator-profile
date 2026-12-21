import assert from "assert";
import { describe, test } from "node:test";
import { UrlInvalid } from "../errors.js";
import {
  buildVerificationDocument,
  loadHtml,
  prepareHtml,
} from "./fetch-html.js";

describe("prepareHtml", () => {
  test("トップページの URL は変換せず、そのページの HTML を取得する", async () => {
    const original = globalThis.fetch;
    const requested: string[] = [];
    globalThis.fetch = async (input) => {
      requested.push(input instanceof Request ? input.url : input.toString());
      return new Response("<html></html>");
    };
    try {
      await prepareHtml("https://example.com/");
      await prepareHtml("https://example.com");
    } finally {
      globalThis.fetch = original;
    }
    assert.deepStrictEqual(requested, [
      "https://example.com/",
      "https://example.com",
    ]);
  });
});

describe("buildVerificationDocument", () => {
  test("相対 src を HTML の取得元 URL を基準に絶対 URL へ解決する", () => {
    const html =
      '<html><body><img integrity="sha256-x" src="/images/a.png"></body></html>';
    const doc = buildVerificationDocument(
      html,
      "https://example.com/articles/1",
    );
    assert.strictEqual(
      doc.querySelector("img")?.getAttribute("src"),
      "https://example.com/images/a.png",
    );
  });
  test("既に絶対 URL の src はそのまま維持する", () => {
    const html =
      '<html><body><img src="https://cdn.example.com/a.png"></body></html>';
    const doc = buildVerificationDocument(
      html,
      "https://example.com/articles/1",
    );
    assert.strictEqual(
      doc.querySelector("img")?.getAttribute("src"),
      "https://cdn.example.com/a.png",
    );
  });
  test("URL として不正な src は書き換えをスキップし、検証全体を止めない", () => {
    const html = '<html><body><img src="http://"><p>ok</p></body></html>';
    assert.doesNotThrow(() => {
      buildVerificationDocument(html, "https://example.com/articles/1");
    });
    const doc = buildVerificationDocument(
      html,
      "https://example.com/articles/1",
    );
    assert.strictEqual(
      doc.querySelector("img")?.getAttribute("src"),
      "http://",
    );
  });
});

describe("loadHtml", () => {
  /** 取得が行われないことを確かめるため、fetch を呼ぶと失敗させる */
  const withoutFetch = async (run: () => Promise<void>) => {
    const original = globalThis.fetch;
    globalThis.fetch = () => assert.fail("fetch が呼ばれた");
    try {
      await run();
    } finally {
      globalThis.fetch = original;
    }
  };

  test("HTML を受け取った場合は取得せず、そのまま使う", async () => {
    await withoutFetch(async () => {
      const html = "<html><body>rendered</body></html>";
      assert.strictEqual(
        await loadHtml("https://ad.example.com/frame", html),
        html,
      );
    });
  });

  test("HTML を受け取った場合も、不正な URL は UrlInvalid", async () => {
    await withoutFetch(async () => {
      const result = await loadHtml("not a url", "<html></html>");
      assert.ok(result instanceof UrlInvalid);
    });
  });

  test("HTML を受け取らない場合も、不正な URL は取得せず UrlInvalid", async () => {
    await withoutFetch(async () => {
      assert.ok((await loadHtml("not a url")) instanceof UrlInvalid);
    });
  });
});

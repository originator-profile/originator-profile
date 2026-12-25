// @vitest-environment happy-dom
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { loadCredentialImage, loadOverlayImage } from "./credential-image";

const id = "https://example.com/logo.png";
const signed = "発行したときの画像";
const replaced = "差し替えた画像";
const digestSRI = `sha256-${createHash("sha256").update(signed).digest("base64")}`;

const contentOf = (url: string) =>
  Buffer.from(url.replace("data:image/png;base64,", ""), "base64").toString();

describe("credential-image", () => {
  const warn = vi.spyOn(console, "warn");
  const error = vi.spyOn(console, "error");
  const fetchImage = vi.fn<typeof fetch>();
  /** 取得するたびに次の画像を返す */
  const serve = (...contents: string[]) => {
    for (const content of contents) {
      fetchImage.mockResolvedValueOnce(
        new Response(content, { headers: { "content-type": "image/png" } }),
      );
    }
  };

  beforeEach(() => {
    warn.mockReset();
    error.mockReset();
    fetchImage.mockReset();
    vi.stubGlobal("fetch", fetchImage);
  });
  afterEach(() => vi.unstubAllGlobals());

  test("一度だけ取得し、照合した応答を返す", async () => {
    serve(signed, replaced);
    expect(contentOf(await loadCredentialImage({ id, digestSRI }))).toBe(
      signed,
    );
    expect(fetchImage).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });

  test("digestSRI と一致しなければ警告し、照合した応答を返す", async () => {
    serve(replaced, signed);
    expect(contentOf(await loadCredentialImage({ id, digestSRI }))).toBe(
      replaced,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("digestSRI verification failed"),
      expect.objectContaining({ detail: id }),
    );
  });

  test("digestSRI がなければ警告し、取得した応答を返す", async () => {
    serve(signed);
    expect(contentOf(await loadCredentialImage({ id }))).toBe(signed);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("digestSRI is missing"),
      expect.objectContaining({ detail: id }),
    );
  });

  test("取得できなければ、元の URL ではなく読み込みに失敗する URL を返す", async () => {
    fetchImage.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await loadCredentialImage({ id, digestSRI })).toBe("data:,");
    expect(warn).not.toHaveBeenCalled();
  });

  test("エラー応答は、本文が画像でも不一致ではなく取得の失敗とする", async () => {
    fetchImage.mockImplementation(
      async () => new Response(replaced, { status: 404 }),
    );
    expect(await loadCredentialImage({ id, digestSRI })).toBe("data:,");
    expect(await loadOverlayImage({ id, digestSRI })).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      new Error("Failed to fetch the image: HTTP 404"),
    );
  });

  test.each([digestSRI, undefined])(
    "digestSRI (%s) と一致しない応答は、オーバーレイに渡さない",
    async (digestSRI) => {
      serve(replaced);
      expect(await loadOverlayImage({ id, digestSRI })).toBe(id);
    },
  );
});

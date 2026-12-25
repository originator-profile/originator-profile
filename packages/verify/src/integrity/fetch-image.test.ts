import { describe, expect, test, vi } from "vitest";
import { createIntegrityMetadata } from "websri";
import type { Logger } from "../logger";
import { ProblemType } from "../result/problem-types";
import { fetchImage } from "./fetch-image";

const id = "https://example.org/logo.png";
const digestOf = async (content: string) =>
  (
    await createIntegrityMetadata(
      "sha256",
      await new Response(content).arrayBuffer(),
    )
  ).toString();

const setup = (content = "image", init?: ResponseInit) => ({
  fetcher: vi.fn<typeof fetch>(async () => new Response(content, init)),
  logger: { warn: vi.fn(), info: vi.fn() } satisfies Logger,
});

describe("fetchImage", () => {
  test("照合した応答の内容を返し、取得は 1 回だけ行う", async () => {
    const { fetcher, logger } = setup("image", {
      headers: { "content-type": "image/png" },
    });
    const { blob, integrity } = await fetchImage(
      { id, digestSRI: await digestOf("image") },
      { fetcher, logger },
    );
    expect(integrity).toBe("matched");
    expect(await blob.text()).toBe("image");
    expect(blob.type).toBe("image/png");
    expect(fetcher).toHaveBeenCalledOnce();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("複数のハッシュ値のいずれかに一致すればよい", async () => {
    const { fetcher, logger } = setup();
    const digestSRI = [await digestOf("other"), await digestOf("image")].join(
      " ",
    );
    const { integrity } = await fetchImage(
      { id, digestSRI },
      { fetcher, logger },
    );
    expect(integrity).toBe("matched");
  });

  test("一致しなければ警告し、後方互換のため内容も返す", async () => {
    const { fetcher, logger } = setup("replaced");
    const { blob, integrity } = await fetchImage(
      { id, digestSRI: await digestOf("image") },
      { fetcher, logger },
    );
    expect(integrity).toBe("mismatched");
    expect(await blob.text()).toBe("replaced");
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({
        type: ProblemType.DigestSriInvalid,
        detail: id,
      }),
    );
  });

  test("使用できるハッシュアルゴリズムがなければ一致しないものとする", async () => {
    const { fetcher, logger } = setup();
    const { integrity } = await fetchImage(
      { id, digestSRI: "md5-ZajifYh5KDgxtmS9i38K1A==" },
      { fetcher, logger },
    );
    expect(integrity).toBe("mismatched");
  });

  test("digestSRI がなければ照合できないことを示す", async () => {
    const { fetcher, logger } = setup();
    const { integrity } = await fetchImage({ id }, { fetcher, logger });
    expect(integrity).toBe("missing");
  });

  test("取得できなければ、一致しない場合と区別して例外を投げる", async () => {
    const { fetcher, logger } = setup("not found", { status: 404 });
    await expect(
      fetchImage(
        { id, digestSRI: await digestOf("image") },
        { fetcher, logger },
      ),
    ).rejects.toThrowError("404");
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

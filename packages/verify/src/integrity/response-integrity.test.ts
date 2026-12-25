import { afterEach, describe, expect, test, vi } from "vitest";
import { createIntegrityMetadataSet, type HashAlgorithm } from "websri";
import { createResponseIntegrity } from "./response-integrity";

const MAX_BYTES = 1000;
const algs = ["sha256", "sha384", "sha512"] as const;

const bytes = (size: number) =>
  Uint8Array.from({ length: size }, (_, i) => (i * 31) % 251);

/** 本文を chunkSize ごとに分けて返すレスポンス */
function chunkedResponse(data: Uint8Array, chunkSize = 300) {
  let offset = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= data.length) return controller.close();
        controller.enqueue(data.slice(offset, offset + chunkSize));
        offset += chunkSize;
      },
    }),
  );
}

async function expected(
  alg: HashAlgorithm | readonly HashAlgorithm[],
  data: Uint8Array<ArrayBuffer>,
) {
  return (await createIntegrityMetadataSet(alg, data.buffer)).toString();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createResponseIntegrity()", () => {
  test.each(
    algs.flatMap((alg) =>
      [0, 1, 999, 1000, 1001, 10_000].map((size) => ({ alg, size })),
    ),
  )("$alg: $size バイトの本文の結果が一括計算と一致する", async (params) => {
    const data = bytes(params.size);

    const result = await createResponseIntegrity(
      [params.alg],
      chunkedResponse(data),
      MAX_BYTES,
    );

    expect(result.toString()).toBe(await expected(params.alg, data));
  });

  test("1 つの chunk が大きくても、一括計算と一致する", async () => {
    const data = bytes(600_000);

    const result = await createResponseIntegrity(
      ["sha256"],
      chunkedResponse(data, data.length),
      MAX_BYTES,
    );

    expect(result.toString()).toBe(await expected("sha256", data));
  });

  test("上限を超える本文でも、複数のアルゴリズムを同時に計算できる", async () => {
    const data = bytes(10_000);

    const result = await createResponseIntegrity(
      algs,
      chunkedResponse(data),
      MAX_BYTES,
    );

    expect(result.size).toBe(3);
    expect(result.toString()).toBe(await expected(algs, data));
  });

  test("上限ちょうどまでは Web Crypto で計算し、超えたら逐次計算する", async () => {
    const digest = vi.spyOn(crypto.subtle, "digest");

    await createResponseIntegrity(
      ["sha256"],
      chunkedResponse(bytes(MAX_BYTES)),
      MAX_BYTES,
    );
    expect(digest).toHaveBeenCalledTimes(1);

    await createResponseIntegrity(
      ["sha256"],
      chunkedResponse(bytes(MAX_BYTES + 1)),
      MAX_BYTES,
    );
    expect(digest).toHaveBeenCalledTimes(1);
  });

  test("本文が無いレスポンスは、空の本文として計算する", async () => {
    const res = new Response(null);
    expect(res.body).toBeNull();

    const result = await createResponseIntegrity(["sha256"], res);

    expect(result.toString()).toBe(await expected("sha256", bytes(0)));
  });

  test("読み取り済みのレスポンスは失敗する", async () => {
    const res = chunkedResponse(bytes(10));
    await res.arrayBuffer();

    await expect(createResponseIntegrity(["sha256"], res)).rejects.toThrow();
  });

  test.each([
    { name: "上限に達する前", failAt: 500 },
    { name: "逐次計算の途中", failAt: 5000 },
  ])("$nameに読み込みが失敗したら、そのエラーで失敗する", async (params) => {
    const error = new TypeError("network error");
    let sent = 0;
    const res = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= params.failAt) return controller.error(error);
          controller.enqueue(bytes(100));
          sent += 100;
        },
      }),
    );

    await expect(
      createResponseIntegrity(["sha256"], res, MAX_BYTES),
    ).rejects.toBe(error);
  });

  test("逐次計算の間、イベントループに処理を譲る", async () => {
    // 時計を読むたびに 1 秒進める
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
    let finished = false;
    const timer = new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(finished), 0);
    });

    await createResponseIntegrity(
      ["sha256"],
      chunkedResponse(bytes(200_000), 100),
      MAX_BYTES,
    );
    finished = true;

    expect(await timer).toBe(false);
  });
});

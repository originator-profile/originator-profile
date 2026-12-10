import { expect, test, vi } from "vitest";
import { createRetryFetch } from "./fetch.ts";

const noSleep = async () => {};

test("createRetryFetch: 200 のときはリトライせず返す", async () => {
  const fetchImpl = vi.fn(async () => new Response("ok", { status: 200 }));
  const retryFetch = createRetryFetch({ fetchImpl, sleep: noSleep });

  const res = await retryFetch("https://example.com");

  expect(res.status).toBe(200);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test("createRetryFetch: 5xx と 429 はリトライして成功を返す", async () => {
  const responses = [
    new Response("bad gateway", { status: 502 }),
    new Response("too many", {
      status: 429,
      headers: { "Retry-After": "1" },
    }),
    new Response("ok", { status: 200 }),
  ];
  const fetchImpl = vi.fn(async () => responses.shift()!);
  const delays: number[] = [];
  const retryFetch = createRetryFetch({
    fetchImpl,
    baseDelayMs: 100,
    sleep: async (ms) => {
      delays.push(ms);
    },
  });

  const res = await retryFetch("https://example.com");

  expect(res.status).toBe(200);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  expect(delays).toStrictEqual([100, 1000]);
});

test("createRetryFetch: 401 など 429 以外の 4xx はリトライしない", async () => {
  const fetchImpl = vi.fn(
    async () => new Response("unauthorized", { status: 401 }),
  );
  const retryFetch = createRetryFetch({ fetchImpl, sleep: noSleep });

  const res = await retryFetch("https://example.com");

  expect(res.status).toBe(401);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test("createRetryFetch: ネットワークエラーは maxRetries 回リトライして失敗する", async () => {
  const fetchImpl = vi.fn(async () => {
    throw new TypeError("fetch failed");
  });
  const retryFetch = createRetryFetch({
    fetchImpl,
    maxRetries: 2,
    sleep: noSleep,
  });

  await expect(retryFetch("https://example.com")).rejects.toThrow(
    "fetch failed",
  );
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});

test("createRetryFetch: デフォルトでタイムアウト用 AbortSignal を渡す", async () => {
  let receivedSignal: AbortSignal | undefined;
  const fetchImpl = vi.fn(
    async (_url: string, options?: { signal?: AbortSignal }) => {
      receivedSignal = options?.signal;
      return new Response("ok", { status: 200 });
    },
  );
  const retryFetch = createRetryFetch({
    fetchImpl,
    timeoutMs: 5000,
    sleep: noSleep,
  });

  await retryFetch("https://example.com");

  expect(receivedSignal).toBeInstanceOf(AbortSignal);
});

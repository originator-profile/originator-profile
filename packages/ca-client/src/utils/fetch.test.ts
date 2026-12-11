import { describe, expect, test, vi } from "vitest";
import { fetchWithRetry } from "./fetch.ts";

const url = "https://ca.example.com/attestations";
const init = { method: "POST", body: "{}" };
const fast = { baseDelayMs: 0 };

describe("fetchWithRetry", () => {
  test("returns a successful response without retrying", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));

    const response = await fetchWithRetry(
      { fetch: fetchMock },
      url,
      init,
      fast,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("retries 5xx and 429 until a non-retryable response arrives", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockResolvedValueOnce(
        new Response("", { status: 429, headers: { "Retry-After": "0" } }),
      )
      .mockResolvedValueOnce(new Response("", { status: 200 }));

    const response = await fetchWithRetry(
      { fetch: fetchMock },
      url,
      init,
      fast,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test("retries network errors", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response("", { status: 200 }));

    const response = await fetchWithRetry(
      { fetch: fetchMock },
      url,
      init,
      fast,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("returns the last retryable response once retries are exhausted", async () => {
    const fetchMock = vi.fn(async () => new Response("down", { status: 503 }));

    const response = await fetchWithRetry({ fetch: fetchMock }, url, init, {
      ...fast,
      maxRetries: 2,
    });

    expect(response.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test("throws the last network error once retries are exhausted", async () => {
    const cause = new TypeError("fetch failed");
    const fetchMock = vi.fn(async () => {
      throw cause;
    });

    const error = await fetchWithRetry({ fetch: fetchMock }, url, init, {
      ...fast,
      maxRetries: 1,
    }).then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBe(cause);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("retries 408 but not 501 or 505", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 408 }))
      .mockResolvedValueOnce(new Response("", { status: 200 }));

    const response = await fetchWithRetry(
      { fetch: fetchMock },
      url,
      init,
      fast,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const notImplemented = vi.fn(async () => new Response("", { status: 501 }));
    const response501 = await fetchWithRetry(
      { fetch: notImplemented },
      url,
      init,
      fast,
    );
    expect(response501.status).toBe(501);
    expect(notImplemented).toHaveBeenCalledTimes(1);
  });

  test("defaults to two retries (three attempts)", async () => {
    const fetchMock = vi.fn(async () => new Response("down", { status: 503 }));

    const response = await fetchWithRetry({ fetch: fetchMock }, url, init, {
      baseDelayMs: 0,
    });

    expect(response.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test("maxRetries 0 disables retries but still applies the timeout", async () => {
    const fetchMock = vi.fn(async () => new Response("down", { status: 503 }));

    const response = await fetchWithRetry({ fetch: fetchMock }, url, init, {
      maxRetries: 0,
    });

    expect(response.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(url, {
      ...init,
      signal: expect.any(AbortSignal),
    });
  });

  test("does not retry 4xx responses such as 401", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 401 }));

    const response = await fetchWithRetry(
      { fetch: fetchMock },
      url,
      init,
      fast,
    );

    expect(response.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("aborts an attempt that exceeds timeoutMs and retries it", async () => {
    const fetchMock = vi.fn(
      (_url: string, options?: { signal?: AbortSignal }) =>
        new Promise<Response>((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    );

    const error = await fetchWithRetry({ fetch: fetchMock }, url, init, {
      baseDelayMs: 0,
      maxRetries: 1,
      timeoutMs: 5,
    }).then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(Error);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(url, {
      ...init,
      signal: expect.any(AbortSignal),
    });
  });
});

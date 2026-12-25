import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadImageUrl, peekImageUrl } from "./image-store";

const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  fetcher.mockImplementation(async () => new Response("image"));
  vi.stubGlobal("fetch", fetcher);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetcher.mockReset();
});

const image = (name: string) => ({ id: `https://example.org/${name}.png` });

test("同じ画像は 1 回だけ取得し、取得を終えたら同期的に得られる", async () => {
  expect(peekImageUrl(image("same"))).toBe(undefined);
  const [a, b] = await Promise.all([
    loadImageUrl(image("same")),
    loadImageUrl(image("same")),
  ]);
  expect(a).toBe(b);
  expect(peekImageUrl(image("same"))).toBe(a);
  expect(fetcher).toHaveBeenCalledOnce();
});

test("digestSRI が異なれば別の画像として照合する", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { id } = image("digest");
  await loadImageUrl({ id });
  await loadImageUrl({ id, digestSRI: "sha256-AAAA" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test("取得できなかった画像は保持せず、次に取得し直す", async () => {
  fetcher.mockRejectedValueOnce(new TypeError("network error"));
  await expect(loadImageUrl(image("retry"))).rejects.toThrowError();
  await expect(loadImageUrl(image("retry"))).resolves.toMatch(/^blob:/);
});

test("保持する数を超えたら、古いものから手放す", async () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const oldest = await loadImageUrl(image("oldest"));
  await Promise.all(
    Array.from({ length: 100 }, (_, i) => loadImageUrl(image(`many-${i}`))),
  );
  expect(revoke).toHaveBeenCalledWith(oldest);
  expect(peekImageUrl(image("oldest"))).toBe(undefined);
  expect(peekImageUrl(image("many-99"))).toBeDefined();
});

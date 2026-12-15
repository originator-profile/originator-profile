import { fetchSiteProfile } from "@originator-profile/presentation";
import { toProblemDetails } from "@originator-profile/verify";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  isSiteProfileFetchError,
  isSiteProfileNotFound,
} from "./verify-website";

const document = { location: { origin: "https://media.example" } } as Document;

/** Site Profile の取得に失敗させ、その失敗を検証結果の問題として得る */
async function problemOf(respond: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(respond));
  const result = await fetchSiteProfile(document);
  if (!(result instanceof Error)) throw new Error("Expected a fetch failure");
  return toProblemDetails(result);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isSiteProfileNotFound", () => {
  test.each([404, 410])(
    "%d の応答は、置かれていないとみなす",
    async (status) => {
      const problem = await problemOf(
        async () => new Response(null, { status }),
      );
      expect(isSiteProfileFetchError(problem)).toBe(true);
      expect(isSiteProfileNotFound(problem)).toBe(true);
    },
  );

  test.each([403, 500, 503])(
    "%d の応答は、取得できなかったとする",
    async (status) => {
      const problem = await problemOf(
        async () => new Response(null, { status }),
      );
      expect(isSiteProfileFetchError(problem)).toBe(true);
      expect(isSiteProfileNotFound(problem)).toBe(false);
    },
  );

  test("通信の失敗は、取得できなかったとする", async () => {
    const problem = await problemOf(() =>
      Promise.reject(new TypeError("Failed to fetch")),
    );
    expect(isSiteProfileNotFound(problem)).toBe(false);
  });

  test("中身が JSON でなければ、取得できなかったとする", async () => {
    const problem = await problemOf(
      async () => new Response("<html></html>", { status: 200 }),
    );
    expect(isSiteProfileNotFound(problem)).toBe(false);
  });

  test("問題が無ければ、置かれていないとはしない", () => {
    expect(isSiteProfileNotFound(undefined)).toBe(false);
  });
});

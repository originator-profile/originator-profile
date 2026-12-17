import { SiteProfileFetchFailed, SiteProfileFetchInvalid } from "./errors";
import { FetchSiteProfileResult } from "./types";

function getSiteProfileUrl(origin: string) {
  return `${origin}/.well-known/sp.json`;
}

/** 本文を JSON として読む。読めなければ中身の不正とする */
function parseJson(body: string) {
  try {
    return JSON.parse(body);
  } catch (error) {
    return new SiteProfileFetchInvalid("Site Profile must be JSON", {
      error: error as Error,
    });
  }
}

/**
 * Site Profile の取得
 * @param doc Document オブジェクト
 */
export async function fetchSiteProfile(
  doc: Document,
): Promise<FetchSiteProfileResult> {
  const siteProfileUrl = getSiteProfileUrl(doc.location.origin);
  try {
    const response = await fetch(siteProfileUrl);
    if (!response.ok) {
      return new SiteProfileFetchFailed("Site Profile fetch failed", {
        error: new Error(`HTTP status code ${response.status}`),
      });
    }
    // NOTE: 本文を読む途中の通信の失敗と、JSON として読めない本文を分ける。
    // 前者は取得の失敗、後者は中身の不正とする
    const result = parseJson(await response.text());
    if (result instanceof SiteProfileFetchInvalid) return result;
    return Array.isArray(result)
      ? new SiteProfileFetchInvalid(
          "Site Profile Must be a single Site Profile",
          {
            payload: result,
          },
        )
      : { result, origin: doc.location.origin };
  } catch (e) {
    if (e instanceof Error || e instanceof window.Error) {
      return new SiteProfileFetchFailed(
        `Site Profile fetch failed:\n${e.message}`,
        { error: e },
      );
    } else {
      return new SiteProfileFetchFailed("Unknown Error", { payload: e });
    }
  }
}

import {
  SiteProfileFetchFailed,
  SiteProfileFetchInvalid,
  type FetchSiteProfileSuccess,
} from "@originator-profile/presentation";
import {
  toProblemDetails,
  verifyWebsite,
  type Logger,
  type OriginatorsOutcome,
  type ProblemDetails,
  type VerificationResult,
  type WebsiteVerificationResult,
} from "@originator-profile/verify";
import { codeOf } from "../utils/problem-code";
import { getRegistry } from "../utils/registry-ops";

/**
 * Site Profile を取得して Web サイトを検証する。
 * @param fetchSiteProfile Site Profile の取得
 * @param options レジストリの検証結果・ロガー・提示対象による絞り込み
 * @returns 検証結果。取得に失敗した場合はその理由を errors に持つ
 */
export async function verifyFetchedWebsite(
  fetchSiteProfile: () => Promise<FetchSiteProfileSuccess>,
  options: {
    verifiedRegistry?: VerificationResult<OriginatorsOutcome>;
    logger?: Logger;
    presentation?: { language: string };
  } = {},
): Promise<WebsiteVerificationResult> {
  const verifiedAt = new Date().toISOString();
  let data: FetchSiteProfileSuccess;
  try {
    data = await fetchSiteProfile();
  } catch (error) {
    // NOTE: 取得できなければ検証を適用していないため、検証範囲と入力の範囲は空
    return {
      status: false,
      securingResults: [],
      warnings: [],
      info: [],
      errors: [toProblemDetails(error)],
      verifiedAt,
      scope: [],
      inputRange: [],
      // NOTE: 取得できなかった結果も、同じ言語のうちは再利用する
      ...(options.presentation && {
        range: {
          basis: "presentation",
          opIds: [],
          pointers: [],
          language: options.presentation.language,
        },
      }),
    };
  }

  return verifyWebsite(data.origin, {
    siteProfile: data.result,
    registry: await getRegistry(),
    ...options,
  });
}

/**
 * Site Profile の取得に失敗したことを表す問題か。
 *
 * Site Profile 未設置はこれに該当する。検証の失敗とは区別する。
 */
export function isSiteProfileFetchError(problem?: ProblemDetails): boolean {
  const code = problem && codeOf(problem.type);
  return (
    code === SiteProfileFetchFailed.code ||
    code === SiteProfileFetchInvalid.code
  );
}

/**
 * Site Profile の取得の失敗が持つ HTTP のステータス
 *
 * NOTE: HTTP のステータスは、取得の失敗の detail (`HTTP status code <n>`) からしか
 * 読めない (presentation の fetchSiteProfile)
 * @returns HTTP の応答を得られなかった失敗なら undefined
 */
function httpStatusOf(problem: ProblemDetails): number | undefined {
  const matched = /^HTTP status code (\d+)$/.exec(problem.detail ?? "");
  return matched ? Number(matched[1]) : undefined;
}

const isFetchFailed = (problem?: ProblemDetails): problem is ProblemDetails =>
  problem !== undefined && codeOf(problem.type) === SiteProfileFetchFailed.code;

/**
 * Site Profile が置かれていないことを表す問題か。
 *
 * 404 と 410 の応答だけを、置かれていないとみなす。そのほかの HTTP のエラー、
 * 通信の失敗、中身の不正は、取得できなかったものとして区別する。
 */
export function isSiteProfileNotFound(problem?: ProblemDetails): boolean {
  if (!isFetchFailed(problem)) return false;
  const status = httpStatusOf(problem);
  return status === 404 || status === 410;
}

/**
 * Site Profile の取得で、HTTP の応答を得られなかったことを表す問題か。
 *
 * 通信の失敗のほか、取得を求めた文書の遷移で取得が取り消された場合もこれに当たる。
 *
 * NOTE: 応答の本文を JSON として読めなかった場合も、応答を得られなかった失敗と
 * 区別できずに含まれる
 */
export function isSiteProfileUnanswered(problem?: ProblemDetails): boolean {
  return isFetchFailed(problem) && httpStatusOf(problem) === undefined;
}

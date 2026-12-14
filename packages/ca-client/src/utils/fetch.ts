export type FetchInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
};

export interface FetchOperations {
  fetch: (url: string, options?: FetchInit) => Promise<Response>;
}

export type RetryOptions = {
  /** 再試行の回数。初回の送信は含まない。0 にすると再試行せず、タイムアウトだけを適用する。 */
  maxRetries?: number;
  /** 指数バックオフの初回待ち時間（ミリ秒）。 */
  baseDelayMs?: number;
  /** 1 回の送信にかける上限時間（ミリ秒）。 */
  timeoutMs?: number;
};

type ResolvedRetryOptions = Required<RetryOptions>;

type Attempt = { response: Response } | { error: unknown };

const MAX_RETRY_AFTER_MS = 30_000;

const resolveRetryOptions = (retry: RetryOptions): ResolvedRetryOptions => ({
  maxRetries: retry.maxRetries ?? 2,
  baseDelayMs: retry.baseDelayMs ?? 500,
  timeoutMs: retry.timeoutMs ?? 30_000,
});

// 一時的な障害とみなすステータス。501・505 のような恒久的な失敗は含めない。
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

const isRetryableStatus = (status: number): boolean =>
  RETRYABLE_STATUSES.has(status);

const retryAfterMs = (response: Response): number | undefined => {
  const header = response.headers.get("retry-after");
  const seconds = Number(header);
  return header !== null && Number.isFinite(seconds) && seconds >= 0
    ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
    : undefined;
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const sendOnce = async (
  fetchOps: FetchOperations,
  url: string,
  init: FetchInit,
  timeoutMs: number,
): Promise<Attempt> => {
  try {
    const response = await fetchOps.fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { response };
  } catch (error) {
    return { error };
  }
};

const isRetryable = (outcome: Attempt): boolean =>
  "error" in outcome || isRetryableStatus(outcome.response.status);

const delayFor = (outcome: Attempt, backoffMs: number): number =>
  ("response" in outcome ? retryAfterMs(outcome.response) : undefined) ??
  backoffMs;

const settle = (outcome: Attempt): Response => {
  if ("error" in outcome) {
    throw outcome.error;
  }
  return outcome.response;
};

/**
 * 通信断・408・429・500/502/503/504 を再試行する。最後の試行の応答は、ステータスの判定を呼び出し側に任せて返す。
 * それ以外のステータス（401 を含む）は再試行せず、そのまま返す。
 * 冪等でないリクエスト（POST など）に使う場合は、呼び出し側で maxRetries: 0 を指定する。
 */
export const fetchWithRetry = async (
  fetchOps: FetchOperations,
  url: string,
  init: FetchInit,
  retry: RetryOptions = {},
): Promise<Response> => {
  const { maxRetries, baseDelayMs, timeoutMs } = resolveRetryOptions(retry);

  for (let attempt = 0; ; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- 再試行は前の試行の結果を見てから行う
    const outcome = await sendOnce(fetchOps, url, init, timeoutMs);
    if (attempt >= maxRetries || !isRetryable(outcome)) {
      return settle(outcome);
    }
    // oxlint-disable-next-line no-await-in-loop -- 再試行は待ってから行う
    await sleep(delayFor(outcome, baseDelayMs * 2 ** attempt));
  }
};

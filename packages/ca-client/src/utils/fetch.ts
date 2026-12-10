export interface FetchOperations {
  fetch: (
    url: string,
    options?: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      signal?: AbortSignal;
    },
  ) => Promise<Response>;
}

export interface RetryOptions {
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  fetchImpl?: FetchOperations["fetch"];
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 500;

const isRetryableStatus = (status: number): boolean =>
  status === 429 || (status >= 500 && status < 600);

const retryDelayMs = (
  attempt: number,
  baseDelayMs: number,
  response?: Response,
): number => {
  const retryAfter = response?.headers.get("retry-after");
  if (retryAfter !== null && retryAfter !== undefined) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return seconds * 1000;
    }
  }
  return baseDelayMs * 2 ** attempt;
};

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export const createRetryFetch = ({
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  baseDelayMs = DEFAULT_BASE_DELAY_MS,
  fetchImpl = (url, options) => fetch(url, options),
  sleep = defaultSleep,
}: RetryOptions = {}): FetchOperations["fetch"] => {
  return async (url, options) => {
    for (let attempt = 0; ; attempt++) {
      const signal = options?.signal ?? AbortSignal.timeout(timeoutMs);
      try {
        const response = await fetchImpl(url, { ...options, signal });
        if (!isRetryableStatus(response.status) || attempt >= maxRetries) {
          return response;
        }
        await response.body?.cancel().catch(() => {});
        await sleep(retryDelayMs(attempt, baseDelayMs, response));
      } catch (error) {
        if (attempt >= maxRetries) {
          throw error;
        }
        await sleep(retryDelayMs(attempt, baseDelayMs));
      }
    }
  };
};

export const defaultFetchOps: FetchOperations = {
  fetch: createRetryFetch(),
};

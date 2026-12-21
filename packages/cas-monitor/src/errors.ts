/** 監視対象の URL が不正 */
export class UrlInvalid extends Error {
  static get code() {
    return "ERR_CAS_MONITOR_URL_INVALID" as const;
  }
  readonly code = UrlInvalid.code;

  constructor(public url: string) {
    super(`URL Invalid: ${url}`);
  }
}

/** 監視対象のページを取得できない */
export class HtmlFetchFailed extends Error {
  static get code() {
    return "ERR_CAS_MONITOR_HTML_FETCH_FAILED" as const;
  }
  readonly code = HtmlFetchFailed.code;

  constructor(
    message: string,
    /** HTTP ステータス。ネットワークエラーの場合は undefined */
    public status?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

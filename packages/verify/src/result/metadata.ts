import type { SecuringResult } from "./types";

/** 検証に用いた入力の出所 */
export type InputSource =
  | { kind: "registry" }
  | { kind: "site-profile" }
  | { kind: "document"; url: string };

/**
 * 提示対象による検証範囲の絞り込み
 *
 * 利用者に提示する VC と、その検証に必要な VC だけを検証した。提示しない VC は
 * 適用しうる検証に数えない。
 */
export type PresentationRange = {
  basis: "presentation";
  /** 範囲の起点とした OP ID */
  opIds: string[];
  /** 検証した要素の位置 (JSONPath) */
  pointers: string[];
  /** Website Profile の選択に用いた言語 */
  language?: string;
};

/**
 * 検証結果が併せて持つ情報
 *
 * @see https://docs.originator-profile.org/ja/opb/verifier-processing-model/
 */
export type VerificationMetadata<Category extends string> = {
  /** 検証時刻 (ISO 8601) */
  verifiedAt: string;
  /**
   * 結果が有効である時刻の境界 (ISO 8601)
   *
   * 用いた VC の有効期間の開始と終了のうち、検証時刻より後で最も早いもの。
   */
  validUntil?: string;
  /** 適用した検証のカテゴリー */
  scope: Category[];
  /** 検証に用いた入力の出所 */
  inputRange: InputSource[];
  /** 提示対象による絞り込み。省略した場合は入力全体を検証した */
  range?: PresentationRange;
};

/**
 * 時刻の境界
 *
 * 用いた VC の有効期間の開始と終了 (iat、exp、validFrom、validUntil) のうち、
 * 検証時刻より後で最も早いもの。
 */
export function timeBoundaryOf(
  securingResults: SecuringResult[],
  verifiedAt: string,
): string | undefined {
  const start = Date.parse(verifiedAt);
  const times = securingResults
    .flatMap(({ issuedAt, expiredAt, validFrom, validUntil }) => [
      issuedAt,
      expiredAt,
      validFrom,
      validUntil,
    ])
    .flatMap((value) => (value ? [Date.parse(value)] : []))
    .filter((time) => time > start);
  if (times.length === 0) return undefined;
  return new Date(Math.min(...times)).toISOString();
}

import type { CheckId } from "./catalog";

/**
 * 重大度
 *
 * - `critical`: 検証失敗が表示される状態。
 * - `major`: 表示上は成功のままだが、仕様上の検証項目が失敗している。
 * - `warning`: 現時点では正常だが、放置すると critical に遷移する。
 * - `deprecation`: 仕様変更への未対応
 */
export type Severity = "critical" | "major" | "warning" | "deprecation";
export type Stage = "registry" | "html" | "sp" | "ops" | "cas";

/**
 * Check の検出元
 *
 * - `error`: 検証失敗のエラー。`codes` は判別に用いるエラーコード
 *   (同じコードが複数の Check に対応するため、最終的な判別は diagnose() が行う)
 * - `problem`: 検証中の通知 (warnings / info)。`type` は ProblemDetails の type
 * - `monitor`: cas-monitor が独自に判定する (エラーにはならない事象)
 */
export type CheckSource =
  | { kind: "error"; codes: readonly string[] }
  | { kind: "problem"; type: string }
  | { kind: "monitor" };

/** Check の定義 */
export interface CatalogEntry {
  stage: Stage;
  severity: Severity;
  title: string;
  remediation: string;
  source: CheckSource;
}

/** OP の要素 (Core Profile / Profile Annotation / Web Media Profile) */
export type OpElement = "core" | "annotations" | "media";

/**
 * 期限の種類
 *
 * - `exp`: VC (JWT) そのものの有効期限。すべての VC が持つ。署名検証時に検証される
 * - `validUntil`: VC が含む情報 (証明) の有効期間の終了。PA / Certificate のみが持つ
 */
export type ExpiryKind = "exp" | "validUntil";

/**
 * 判定結果
 *
 * 対象を示す項目 (caId など) は、Check の種類によって存在しないため省略可能。
 */
export interface Finding {
  checkId: CheckId;
  /** 発生箇所。レジストリ由来の場合は catalog の値に関わらず "registry" */
  stage: Stage;
  severity: Severity;
  title: string;
  /** 原因 (元のエラーメッセージなど) */
  cause: string;
  remediation: string;
  /** この Finding の原因となった上流の Check */
  causedBy?: CheckId[];
  /** CAS 内での CA の位置 */
  caIndex?: number;
  caId?: string;
  /** CA の target 内での位置 */
  targetIndex?: number;
  targetType?: string;
  cssSelector?: string;
  /** OP の ID (Core Profile の credentialSubject.id) */
  opId?: string;
  /** OP のうち問題のある要素 */
  opElement?: OpElement;
  /** opElement が annotations / media の場合の位置 */
  elementIndex?: number;
  /** 期限 (ISO 8601) */
  expiresAt?: string;
  /** 期限の種類 */
  expiryKind?: ExpiryKind;
  expected?: string;
  actual?: string;
  /** NOTE: 実行間の状態の保存が必要なため、現時点では設定しない */
  firstSeenAt?: string;
  /** NOTE: 実行間の状態の保存が必要なため、現時点では設定しない */
  lastGoodRunAt?: string;
  errorCode?: string;
  detail?: unknown;
}

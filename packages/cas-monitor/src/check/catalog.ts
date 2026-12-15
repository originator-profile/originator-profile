import {
  CredentialsFetchFailed,
  SiteProfileFetchFailed,
  SiteProfileFetchInvalid,
} from "@originator-profile/presentation";
import {
  CaInvalid,
  CaVerifyFailed,
  CertificateExpired,
  CertificateNotSupported,
  CoreProfileNotFound,
  IntegrityFetchFailed,
  IntegrityVerificationFailed,
  OpsInvalid,
  OpsVerifyFailed,
  OpVerifyFailed,
  ProblemType,
  SiteProfileInvalid,
  SiteProfileVerifyFailed,
} from "@originator-profile/verify";
import type { CatalogEntry } from "./types";

const VcCode = {
  decodeFailed: "ERR_VC_DECODE_FAILED",
  verifyFailed: "ERR_VC_VERIFY_FAILED",
  validationFailed: "ERR_VC_VALIDATION_FAILED",
} as const;

/** VcVerifyFailed.result.error (JOSEError) のコード */
const JoseCode = {
  jwtExpired: "ERR_JWT_EXPIRED",
  claimValidationFailed: "ERR_JWT_CLAIM_VALIDATION_FAILED",
  signatureVerificationFailed: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  noMatchingKey: "ERR_JWKS_NO_MATCHING_KEY",
} as const;

/**
 * Check の一覧
 *
 * キーが checkId (運用方針は README の「Check ID」を参照)。
 * 1 つのエラーコードが複数の Check に対応する場合 (例: CaVerifyFailed は署名失敗・
 * URL 不一致・integrity 不一致で共通) は、diagnose() が内側のエラーや復号済みの
 * CA を見て判別する。どの Check にも当てはまらない失敗は UNCLASSIFIED とする。
 */
export const catalog = {
  // 入力時の Check
  URL_INVALID: {
    stage: "html",
    severity: "critical",
    title: "監視対象の URL が不正",
    remediation:
      "入力ファイルの urls に、URL として解釈できる値を指定してください",
    source: { kind: "monitor" },
  },
  REGISTRY_OPS_INVALID: {
    stage: "registry",
    severity: "critical",
    title: "REGISTRY_OPS を読み込めない",
    remediation:
      "環境変数 REGISTRY_OPS に、Core Profile 発行者の OPS を JSON で設定してください",
    // JSON パース失敗 (SyntaxError) もこの Check に含める
    source: { kind: "error", codes: [OpsInvalid.code] },
  },
  HTML_FETCH_FAILED: {
    stage: "html",
    severity: "critical",
    title: "ページを取得できない",
    remediation:
      "ページが公開されているか、HTTP ステータスとネットワーク到達性を確認してください",
    source: { kind: "monitor" },
  },
  // CAS の取得
  CAS_FETCH_FAILED: {
    stage: "cas",
    severity: "critical",
    title: "CAS を取得できない",
    remediation:
      "外部参照している CAS が取得でき、JSON を返すことを確認してください",
    source: { kind: "error", codes: [CredentialsFetchFailed.code] },
  },
  CAS_NOT_FOUND: {
    stage: "cas",
    severity: "critical",
    title: "ページに CAS が設置されていない",
    remediation:
      "ページに CAS を埋め込むか、外部参照の script 要素を設置してください",
    // CAS が 0 件の場合 verifyCas は空配列を返し、検証を通過してしまう
    // CAS-Monitor では CAS が配置されていることを前提としているため、critical に設定
    source: { kind: "monitor" },
  },
  // CA の形式
  CA_MALFORMED: {
    stage: "cas",
    severity: "critical",
    title: "CA を復号できない",
    remediation: "CA が正しい JWT VC 形式であることを確認してください",
    source: { kind: "error", codes: [CaInvalid.code, VcCode.decodeFailed] },
  },
  CA_SCHEMA_INVALID: {
    stage: "cas",
    severity: "critical",
    title: "CA がデータモデルに適合しない",
    remediation:
      "CA の credentialSubject などの構造を仕様に合わせて再発行してください",
    // NOTE: validator を渡した場合のみ発生する
    source: { kind: "error", codes: [CaInvalid.code, VcCode.validationFailed] },
  },
  ALLOWED_URL_MISSING: {
    stage: "cas",
    severity: "critical",
    title: "CA に allowedUrl がない",
    remediation: "CA に allowedUrl を指定して再発行してください",
    source: { kind: "error", codes: [CaInvalid.code] },
  },
  ALLOWED_ORIGIN_DEPRECATED: {
    stage: "cas",
    // 廃止済みのため、非推奨の通知ではなく検証失敗になる
    severity: "critical",
    title: "CA に廃止された allowedOrigin が含まれる",
    remediation:
      "allowedOrigin を削除し、allowedUrl に置き換えて再発行してください",
    source: { kind: "error", codes: [CaInvalid.code] },
  },
  TARGET_EMPTY: {
    stage: "cas",
    severity: "critical",
    title: "CA の target が空",
    remediation: "CA の target に検証対象を 1 件以上指定して再発行してください",
    source: { kind: "error", codes: [CaInvalid.code] },
  },
  CA_INVALID: {
    stage: "cas",
    severity: "critical",
    title: "CA が無効な形式 (その他)",
    remediation: "detail のメッセージを確認し、CA を再発行してください",
    // CaInvalid のうち、上記のいずれにも当てはまらないもの
    source: { kind: "error", codes: [CaInvalid.code] },
  },
  // CA の発行者・署名・期限
  CA_ISSUER_NOT_FOUND: {
    stage: "cas",
    severity: "critical",
    title: "CA 発行者の Core Profile が見つからない",
    remediation:
      "CA の issuer に対応する OP を、ページの OPS または Site Profile に含めてください",
    // SP / OPS の検証失敗に連鎖して発生する場合、diagnose() は causedBy に上流の Check を記録する
    source: { kind: "error", codes: [CoreProfileNotFound.code] },
  },
  CA_SIGNATURE_INVALID: {
    stage: "cas",
    severity: "critical",
    title: "CA の署名を検証できない",
    remediation:
      "CA の署名鍵が、発行者の Core Profile の jwks に含まれる鍵と一致しているか確認してください",
    source: {
      kind: "error",
      codes: [
        CaVerifyFailed.code,
        VcCode.verifyFailed,
        JoseCode.signatureVerificationFailed,
        JoseCode.noMatchingKey,
      ],
    },
  },
  CA_EXPIRED: {
    stage: "cas",
    severity: "critical",
    title: "CA の有効期限切れ",
    remediation: "CA を再発行してください",
    source: {
      kind: "error",
      codes: [CaVerifyFailed.code, VcCode.verifyFailed, JoseCode.jwtExpired],
    },
  },
  CA_VERIFY_FAILED: {
    stage: "cas",
    severity: "critical",
    title: "CA の検証に失敗 (その他)",
    remediation: "detail のメッセージを確認してください",
    // CaVerifyFailed のうち、上記・下記のいずれにも当てはまらないもの
    source: { kind: "error", codes: [CaVerifyFailed.code] },
  },
  // CA の対象 (URL・integrity)
  URL_NOT_ALLOWED: {
    stage: "cas",
    severity: "critical",
    title: "ページの URL が CA の allowedUrl に含まれない",
    remediation:
      "CA の allowedUrl にページの URL が一致するパターンを含めて再発行してください",
    // CaVerifyFailed と共通のコードのため、復号済み CA の allowedUrl と
    // ページの URL で verifyAllowedUrl を再評価して判別する
    source: { kind: "error", codes: [CaVerifyFailed.code] },
  },
  TARGET_MISSING: {
    stage: "cas",
    severity: "critical",
    title:
      "CA の target が指す要素が見つからない、または外部リソースを取得できない",
    remediation:
      "target の cssSelector に一致する要素がページにあるか、参照先のリソースを取得できるか確認してください",
    // 要素が見つからない場合 (verify は integrity の不一致として返し、計算値が空になる)
    // と、外部リソースの取得で例外が発生した場合 (IntegrityFetchFailed) を含む
    source: {
      kind: "error",
      codes: [CaVerifyFailed.code, IntegrityFetchFailed.code],
    },
  },
  TARGET_DRIFTED: {
    stage: "cas",
    severity: "critical",
    title: "コンテンツが CA の integrity と一致しない",
    remediation:
      "CA 発行後にコンテンツが変更されていないか確認し、変更した場合は CA を再発行してください",
    // 外部リソースが HTTP エラー (404 など) を返した場合も、その応答の本文との
    // 不一致としてここに含まれる
    source: {
      kind: "error",
      codes: [CaVerifyFailed.code, IntegrityVerificationFailed.code],
    },
  },
  // CA の通知 (warnings)
  VISIBLE_TEXT_TARGET_DEPRECATED: {
    stage: "cas",
    severity: "deprecation",
    title: "非推奨の VisibleTextTargetIntegrity を使用",
    remediation:
      "TextTargetIntegrity などに置き換えてください (2027 年 10 月以降に廃止予定)",
    source: {
      kind: "problem",
      type: ProblemType.VisibleTextTargetIntegrityDeprecated,
    },
  },
  IMAGE_DIGEST_SRI_MISSING: {
    stage: "cas",
    severity: "warning",
    title: "画像 (CA / PA / WSP の image、WMP の logo) に digestSRI がない",
    remediation: "画像に digestSRI を指定して VC を再発行してください",
    // stage は通知の発生箇所 (CA / OP / SP) で決まる
    source: { kind: "problem", type: ProblemType.DigestSriMissing },
  },
  IMAGE_DIGEST_SRI_INVALID: {
    stage: "cas",
    severity: "warning",
    title:
      "画像 (CA / PA / WSP の image、WMP の logo) が digestSRI と一致しない",
    remediation:
      "画像が差し替えられていないか確認し、差し替えた場合は VC を再発行してください",
    // stage は通知の発生箇所 (CA / OP / SP) で決まる
    // 移行期間中は検証失敗ではなく警告として通知される
    source: { kind: "problem", type: ProblemType.DigestSriInvalid },
  },
  // CA の期限 (予防)
  CA_EXPIRING: {
    stage: "cas",
    severity: "warning",
    title: "CA の有効期限が近い",
    remediation: "有効期限が迫っているため、期限までに CA を再発行してください",
    source: { kind: "monitor" },
  },
  // OPS (CA の発行者)
  OPS_FETCH_FAILED: {
    stage: "ops",
    severity: "critical",
    title: "OPS を取得できない",
    remediation:
      "外部参照している OPS の URL が取得でき、JSON を返すことを確認してください",
    source: { kind: "error", codes: [CredentialsFetchFailed.code] },
  },
  OPS_INVALID: {
    stage: "ops",
    severity: "critical",
    title: "OPS を復号できない",
    remediation: "OPS の各 OP が正しい JWT VC 形式であることを確認してください",
    source: { kind: "error", codes: [OpsInvalid.code] },
  },
  OP_ISSUER_NOT_FOUND: {
    stage: "ops",
    severity: "critical",
    title: "PA / WMP 発行者の Core Profile が見つからない",
    remediation: "PA / WMP の issuer に対応する OP を OPS に含めてください",
    source: {
      kind: "error",
      codes: [OpsVerifyFailed.code, CoreProfileNotFound.code],
    },
  },
  CERT_EXPIRED: {
    stage: "ops",
    severity: "critical",
    title: "証明書 (PA) の有効期間 (validUntil) が終了",
    remediation: "証明書を更新し、OPS を更新してください",
    source: {
      kind: "error",
      codes: [OpsVerifyFailed.code, CertificateExpired.code],
    },
  },
  CERT_NOT_YET_VALID: {
    stage: "ops",
    severity: "critical",
    title: "証明書 (PA) の有効期間 (validFrom) が開始していない",
    remediation: "証明書の validFrom を確認してください",
    // CertificateExpired("Certificate not yet valid")
    source: {
      kind: "error",
      codes: [OpsVerifyFailed.code, CertificateExpired.code],
    },
  },
  OP_EXPIRED: {
    stage: "ops",
    severity: "critical",
    title: "OP の VC (Core Profile / PA / WMP) の有効期限 (exp) 切れ",
    remediation: "VC の発行者に再発行を依頼し、OPS を更新してください",
    source: {
      kind: "error",
      codes: [
        OpsVerifyFailed.code,
        OpVerifyFailed.code,
        VcCode.verifyFailed,
        JoseCode.jwtExpired,
      ],
    },
  },
  OP_VERIFY_FAILED: {
    stage: "ops",
    severity: "critical",
    title: "OP の検証に失敗 (その他)",
    remediation: "detail のメッセージを確認してください",
    // 署名・期限切れ (VcVerifyFailed) などを含む。必要になれば CA と同様に細分化する
    source: {
      kind: "error",
      codes: [OpsVerifyFailed.code, OpVerifyFailed.code],
    },
  },
  CERT_NOT_SUPPORTED: {
    stage: "ops",
    // 廃止済みのため、非推奨の通知ではなく検証失敗になる
    severity: "critical",
    title: "OP に廃止された Certificate が含まれる",
    remediation:
      "証明書の発行者に、Profile Annotation 形式での再発行を依頼してください",
    source: {
      kind: "error",
      codes: [OpsVerifyFailed.code, CertificateNotSupported.code],
    },
  },
  CERT_EXPIRING: {
    stage: "ops",
    severity: "warning",
    title: "証明書 (PA) の有効期間 (validUntil) の終了が近い",
    remediation: "期限までに証明書の更新し、OPS を更新してください",
    // 検証済み PA の validUntil と、しきい値から判定する。PA の exp は OP_EXPIRING
    source: { kind: "monitor" },
  },
  OP_EXPIRING: {
    stage: "ops",
    severity: "warning",
    title: "OP の VC (Core Profile / PA / WMP) の有効期限 (exp) が近い",
    remediation: "期限までに再発行してください",
    // レジストリ由来の OP の場合、diagnose() が stage を registry に置き換える
    source: { kind: "monitor" },
  },
  // SP
  SP_FETCH_FAILED: {
    stage: "sp",
    severity: "major",
    title: "Site Profile を取得できない",
    remediation:
      "Site Profile を設置するか、/.well-known/sp.json が取得できることを確認してください",
    source: { kind: "error", codes: [SiteProfileFetchFailed.code] },
  },
  SP_FETCH_INVALID: {
    stage: "sp",
    severity: "major",
    title: "Site Profile が単一のオブジェクトではない",
    remediation:
      "/.well-known/sp.json を配列ではなく、単一の Site Profile オブジェクトにしてください",
    // NOTE: sp.json が JSON の配列の場合のみ。JSON として不正な場合や HTTP エラーは SP_FETCH_FAILED
    source: { kind: "error", codes: [SiteProfileFetchInvalid.code] },
  },
  SP_INVALID: {
    stage: "sp",
    severity: "critical",
    title: "Site Profile を復号できない",
    remediation:
      "Site Profile の各 VC が正しい形式であることを確認してください",
    source: { kind: "error", codes: [SiteProfileInvalid.code] },
  },
  SP_VERIFY_FAILED: {
    stage: "sp",
    severity: "critical",
    title: "Site Profile の検証に失敗",
    remediation: "detail のメッセージを確認してください",
    source: { kind: "error", codes: [SiteProfileVerifyFailed.code] },
  },
  // 分類不能
  UNCLASSIFIED: {
    stage: "cas",
    severity: "critical",
    title: "分類できない失敗",
    remediation:
      "detail を確認してください。繰り返し発生する場合は catalog への追加を検討してください",
    source: { kind: "monitor" },
  },
} as const satisfies Record<string, CatalogEntry>;

export type CheckId = keyof typeof catalog;

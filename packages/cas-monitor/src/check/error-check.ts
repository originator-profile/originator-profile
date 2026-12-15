import type { OpVc } from "@originator-profile/model";
import {
  CredentialsFetchFailed,
  SiteProfileFetchFailed,
  SiteProfileFetchInvalid,
} from "@originator-profile/presentation";
import {
  CaInvalid,
  CasVerifyFailed,
  CaVerifyFailed,
  CertificateExpired,
  CertificateNotSupported,
  CoreProfileNotFound,
  OpsInvalid,
  OpsVerifyFailed,
  OpVerifyFailed,
  SiteProfileInvalid,
  SiteProfileVerifyFailed,
  verifyAllowedUrl,
  type ProblemDetails,
} from "@originator-profile/verify";
import { HtmlFetchFailed, UrlInvalid } from "../errors.js";
import type { CasMonitorVerificationResult } from "../types.js";
import type { VerificationStage } from "../verify/fetch-and-verify-all.js";
import { catalog, type CheckId } from "./catalog.js";
import type {
  CatalogEntry,
  ExpiryKind,
  Finding,
  OpElement,
  Severity,
  Stage,
} from "./types.js";

/** 発生した段階を伴う通知 */
export type StagedProblem = ProblemDetails & {
  /** 通知が発生した検証の段階。省略時は catalog の stage */
  stage?: VerificationStage;
};

export type DiagnoseContext = {
  /** allowedUrl の評価に用いた URL (runCasVerification に渡した URL と同じもの) */
  url: string;
  /** 検証中に収集した通知 (collectProblems() の warnings と info) */
  problems?: StagedProblem[];
  /** 判定時刻 (デフォルト: 現在時刻) */
  now?: Date;
  /** 期限が近いとみなす日数 (デフォルト: 30) */
  expiringWithinDays?: number;
};

const DEFAULT_EXPIRING_WITHIN_DAYS = 30;

/** @originator-profile/securing-mechanism は依存に含まれないため、コードで判別する */
const VC_DECODE_FAILED = "ERR_VC_DECODE_FAILED";
const VC_VERIFY_FAILED = "ERR_VC_VERIFY_FAILED";
const VC_VALIDATION_FAILED = "ERR_VC_VALIDATION_FAILED";
const JWT_EXPIRED = "ERR_JWT_EXPIRED";
const JWS_SIGNATURE_VERIFICATION_FAILED =
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED";
const JWKS_NO_MATCHING_KEY = "ERR_JWKS_NO_MATCHING_KEY";

const severityOrder: Record<Severity, number> = {
  critical: 0,
  major: 1,
  warning: 2,
  deprecation: 3,
};
const stageOrder: Record<Stage, number> = {
  registry: 0,
  html: 1,
  sp: 2,
  ops: 3,
  cas: 4,
};

type Extra = Partial<Omit<Finding, "checkId" | "title" | "remediation">>;

function finding(checkId: CheckId, cause: string, extra: Extra = {}): Finding {
  const entry: CatalogEntry = catalog[checkId];
  return {
    checkId,
    stage: entry.stage,
    severity: entry.severity,
    title: entry.title,
    remediation: entry.remediation,
    cause,
    ...extra,
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const codeOf = (value: unknown): string | undefined =>
  isObject(value) && typeof value.code === "string" ? value.code : undefined;

/** 復号済み VC の doc (復号できていなければ undefined) */
const docOf = (vc: unknown): Record<string, unknown> | undefined =>
  isObject(vc) && isObject(vc.doc) ? vc.doc : undefined;

/** credentialSubject.id */
const subjectIdOf = (vc: unknown): string | undefined => {
  const subject = docOf(vc)?.credentialSubject;
  return isObject(subject) && typeof subject.id === "string"
    ? subject.id
    : undefined;
};

const stringOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const messageOf = (value: unknown): string | undefined =>
  value instanceof Error ? value.message : undefined;

/** VC のエラー (VcDecodeFailed など) が result.error に持つ、内側のエラー */
const causeOf = (vcError: unknown): unknown =>
  isObject(vcError) && isObject(vcError.result)
    ? vcError.result.error
    : undefined;

/** VC (JWT) そのものの有効期限 (exp)。すべての VC が持つ */
const expOf = (vc: unknown): Date | undefined =>
  isObject(vc) && vc.expiredAt instanceof Date ? vc.expiredAt : undefined;

/** VC が含む証明の有効期間の終了 (validUntil)。PA のみが持つ */
function validUntilOf(vc: unknown): Date | undefined {
  const value = stringOf(docOf(vc)?.validUntil);
  const time = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time);
}

/** JOSE のエラー (JWTExpired など) が持つ、署名を検証していない JWT ペイロード */
const josePayloadOf = (jose: unknown): Record<string, unknown> | undefined =>
  isObject(jose) && isObject(jose.payload) ? jose.payload : undefined;

/** JOSE のエラーが持つペイロードの exp (ISO 8601) */
function joseExpOf(jose: unknown): string | undefined {
  const exp = josePayloadOf(jose)?.exp;
  return typeof exp === "number"
    ? new Date(exp * 1000).toISOString()
    : undefined;
}

/** VC (JWT) の exp 切れによる検証失敗か */
const isVcExpired = (error: unknown): boolean =>
  codeOf(error) === VC_VERIFY_FAILED && codeOf(causeOf(error)) === JWT_EXPIRED;

/** "$.cas[1].attestation" から CA の位置を取り出す */
const caIndexOf = (at?: string): number | undefined => {
  const match = at?.match(/^\$\.cas\[(\d+)\]/);
  return match ? Number(match[1]) : undefined;
};

/** CaVerifyFailed のメッセージから取り出した、失敗した target */
type FailedTarget = {
  index: number;
  /** 計算値。不一致の場合のみ存在し、要素が見つからなければ空文字列 */
  calculated?: string;
};

/**
 * CaVerifyFailed のメッセージから失敗した target を取り出す
 *
 * 例: "... for element(s): target[0] Expected: sha256-a, Calculated: , target[1] Expected: sha256-b, Calculated: sha256-x"
 */
const failedTargetsOf = (message: string): FailedTarget[] =>
  message.split(/(?=target\[\d+\])/).flatMap((segment) => {
    const index = segment.match(/^target\[(\d+)\]/)?.[1];
    if (index === undefined) return [];
    const calculated = segment.match(/Calculated:(.*)$/s)?.[1];
    return [
      {
        index: Number(index),
        calculated: calculated?.replace(/,\s*$/, "").trim(),
      },
    ];
  });

function unclassified(
  error: unknown,
  stage: Stage,
  extra: Extra = {},
): Finding {
  return finding(
    "UNCLASSIFIED",
    error instanceof Error ? error.message : String(error),
    { errorCode: codeOf(error), ...extra, stage, detail: error },
  );
}

/**
 * OP の ID
 *
 * 署名検証に失敗した Core Profile は復号済みの VC を持たないため、JOSE のエラーが
 * 持つペイロード (exp 切れなど) から取り出す。取り出せなければ undefined
 */
const opIdOf = (op: OpVerifyFailed): string | undefined =>
  subjectIdOf(op.result.core) ??
  (op.result.core instanceof CoreProfileNotFound
    ? subjectIdOf(op.result.core.result)
    : subjectIdOf({ doc: josePayloadOf(causeOf(op.result.core)) }));

function opVerifyFailed(op: OpVerifyFailed, error: Error, at: Extra): Finding {
  return finding("OP_VERIFY_FAILED", op.message, {
    ...at,
    errorCode: codeOf(error),
    detail: error.message,
  });
}

function issuerNotFound(error: CoreProfileNotFound<OpVc>, at: Extra): Finding {
  return finding("OP_ISSUER_NOT_FOUND", error.message, {
    ...at,
    errorCode: error.code,
    expected: stringOf(docOf(error.result)?.issuer),
  });
}

function certificateExpired(
  error: CertificateExpired<OpVc>,
  at: Extra,
  now: Date,
): Finding {
  const doc = docOf(error.result);
  const validFrom = stringOf(doc?.validFrom);
  const notYetValid = validFrom !== undefined && now < new Date(validFrom);
  return finding(
    notYetValid ? "CERT_NOT_YET_VALID" : "CERT_EXPIRED",
    error.message,
    {
      ...at,
      errorCode: error.code,
      expected: notYetValid
        ? `validFrom: ${validFrom}`
        : `validUntil: ${stringOf(doc?.validUntil)}`,
      actual: now.toISOString(),
      ...(!notYetValid && {
        expiryKind: "validUntil",
        expiresAt: validUntilOf(error.result)?.toISOString(),
      }),
    },
  );
}

/** OP の要素の VC (JWT) の exp 切れ */
function opExpired(error: Error, at: Extra): Finding {
  const jose = causeOf(error);
  return finding("OP_EXPIRED", error.message, {
    ...at,
    errorCode: codeOf(error),
    expiryKind: "exp",
    expiresAt: joseExpOf(jose),
    detail: messageOf(jose),
  });
}

/** OP の要素の検証失敗 */
type ElementError = { element: OpElement; index?: number; error: Error };

function elementErrorsOf(op: OpVerifyFailed): ElementError[] {
  const { core, annotations, media } = op.result;
  const listed = (element: OpElement, list?: readonly unknown[]) =>
    (list ?? []).flatMap((value, index): ElementError[] =>
      value instanceof Error ? [{ element, index, error: value }] : [],
    );
  return [
    ...(core instanceof Error
      ? [{ element: "core" as const, error: core }]
      : []),
    ...listed("annotations", annotations),
    ...listed("media", media),
  ];
}

function elementFinding(
  { element, index, error }: ElementError,
  op: OpVerifyFailed,
  base: Extra,
  now: Date,
): Finding {
  const at: Extra = { ...base, opElement: element, elementIndex: index };
  if (isVcExpired(error)) return opExpired(error, at);
  if (error instanceof CertificateExpired) {
    return certificateExpired(error, at, now);
  }
  if (error instanceof CertificateNotSupported) {
    return finding("CERT_NOT_SUPPORTED", error.message, {
      ...at,
      errorCode: error.code,
    });
  }
  // NOTE: Core Profile の CoreProfileNotFound はレジストリに発行者がいないことを示す
  if (error instanceof CoreProfileNotFound && element !== "core") {
    return issuerNotFound(error, at);
  }
  return opVerifyFailed(op, error, at);
}

/** OP の失敗を、失敗した要素 (Core Profile / PA / WMP) ごとに分類する */
function opFindings(op: OpVerifyFailed, at: Extra, now: Date): Finding[] {
  const findings = elementErrorsOf(op).map((e) =>
    elementFinding(e, op, at, now),
  );
  return findings.length > 0
    ? findings
    : [finding("OP_VERIFY_FAILED", op.message, at)];
}

/**
 * OPS の検証失敗を OP ごとに分類する
 * @param registryCount 先頭に連結したレジストリの OP の件数。これより前の位置はレジストリ由来
 */
function classifyOps(
  error: OpsVerifyFailed,
  stage: Stage,
  registryCount: number,
  now: Date,
): Finding[] {
  return error.result.flatMap((op, index) =>
    op instanceof OpVerifyFailed
      ? opFindings(
          op,
          {
            stage: index < registryCount ? "registry" : stage,
            opId: opIdOf(op),
            errorCode: op.code,
          },
          now,
        )
      : [],
  );
}

/** 期限の判定対象 */
type ExpiryCandidate = {
  checkId: CheckId;
  expiryKind: ExpiryKind;
  opElement: OpElement;
  elementIndex?: number;
  expiresAt?: Date;
};

/**
 * 期限の判定対象の OP
 *
 * 検証に失敗した OP (OpVerifyFailed) も、検証を通った要素は判定する。検証に
 * 失敗した要素は Error のまま含まれ、判定から除く。
 */
type OpElements = {
  opId?: string;
  core?: unknown;
  annotations?: readonly unknown[];
  media?: readonly unknown[];
};

/** 検証を通った VC か (検証に失敗した要素は Error) */
const isVerifiedVc = (vc: unknown): boolean =>
  isObject(vc) && !(vc instanceof Error);

function opElementsOf(op: unknown): OpElements | undefined {
  if (op instanceof OpVerifyFailed) return { ...op.result, opId: opIdOf(op) };
  if (!isVerifiedVc(op) || !isObject(op)) return undefined;
  return { ...(op as OpElements), opId: subjectIdOf(op.core) };
}

/**
 * OP の期限の判定対象
 *
 * exp はすべての要素の VC そのものの期限 (OP_EXPIRING)、validUntil は PA の
 * 証明の有効期間 (CERT_EXPIRING) として別々に判定する
 */
function expiryCandidatesOf(op: OpElements): ExpiryCandidate[] {
  const exp = (
    opElement: OpElement,
    vc: unknown,
    elementIndex?: number,
  ): ExpiryCandidate => ({
    checkId: "OP_EXPIRING",
    expiryKind: "exp",
    opElement,
    elementIndex,
    expiresAt: expOf(vc),
  });
  const verified = (
    list: readonly unknown[] | undefined,
    candidates: (vc: unknown, index: number) => ExpiryCandidate[],
  ) =>
    (list ?? []).flatMap((vc, index) =>
      isVerifiedVc(vc) ? candidates(vc, index) : [],
    );
  return [
    ...(isVerifiedVc(op.core) ? [exp("core", op.core)] : []),
    ...verified(op.annotations, (vc, index) => [
      exp("annotations", vc, index),
      {
        checkId: "CERT_EXPIRING",
        expiryKind: "validUntil",
        opElement: "annotations",
        elementIndex: index,
        expiresAt: validUntilOf(vc),
      },
    ]),
    ...verified(op.media, (vc, index) => [exp("media", vc, index)]),
  ];
}

function expiringFinding(
  checkId: CheckId,
  expiresAt: Date,
  at: Extra,
): Finding {
  return finding(checkId, `Expires at ${expiresAt.toISOString()}`, {
    ...at,
    expiresAt: expiresAt.toISOString(),
  });
}

/**
 * OPS に含まれる OP の一覧 (位置を保つ)
 *
 * 検証済みの OPS と、検証に失敗した OPS (OpsVerifyFailed) の要素を返す。
 * 復号のみで検証していない OPS (OpsInvalid) や取得失敗は対象外
 */
function opsListOf(ops: unknown): readonly unknown[] {
  if (Array.isArray(ops)) return ops;
  if (ops instanceof OpsVerifyFailed) return ops.result;
  return [];
}

/** 検証を通った OP の要素の期限の接近 */
function expiringOps(
  ops: unknown,
  stage: Stage,
  registryCount: number,
  isExpiring: (expiresAt?: Date) => expiresAt is Date,
): Finding[] {
  return opsListOf(ops).flatMap((value, index) => {
    const op = opElementsOf(value);
    if (!op) return [];
    const base: Extra = {
      stage: index < registryCount ? "registry" : stage,
      opId: op.opId,
    };
    return expiryCandidatesOf(op).flatMap(({ checkId, expiresAt, ...at }) =>
      isExpiring(expiresAt)
        ? [expiringFinding(checkId, expiresAt, { ...base, ...at })]
        : [],
    );
  });
}

type Doc = Record<string, unknown> | undefined;

/** CaInvalid の判別。上から順に評価し、最初に当てはまったものとする */
const caInvalidRules: [CheckId, (doc: Doc, innerCode?: string) => boolean][] = [
  ["CA_MALFORMED", (_, innerCode) => innerCode === VC_DECODE_FAILED],
  ["CA_SCHEMA_INVALID", (_, innerCode) => innerCode === VC_VALIDATION_FAILED],
  ["ALLOWED_ORIGIN_DEPRECATED", (doc) => Boolean(doc?.allowedOrigin)],
  ["ALLOWED_URL_MISSING", (doc) => doc !== undefined && !doc.allowedUrl],
  [
    "TARGET_EMPTY",
    (doc) => Array.isArray(doc?.target) && doc.target.length === 0,
  ],
];

function classifyCaInvalid(
  error: CaInvalid,
  inner: unknown,
  at: Extra,
): Finding {
  const doc = docOf(inner);
  const innerCode = codeOf(inner);
  const rule = caInvalidRules.find(([, matches]) => matches(doc, innerCode));
  return finding(rule?.[0] ?? "CA_INVALID", error.message, {
    ...at,
    detail: messageOf(causeOf(inner)) ?? messageOf(inner),
  });
}

/** 署名・期限の失敗 (JOSE のエラーコード) の判別 */
function joseCheckIdOf(jose: unknown): CheckId {
  const code = codeOf(jose);
  if (code === JWT_EXPIRED) return "CA_EXPIRED";
  if (
    code === JWS_SIGNATURE_VERIFICATION_FAILED ||
    code === JWKS_NO_MATCHING_KEY
  ) {
    return "CA_SIGNATURE_INVALID";
  }
  return "CA_VERIFY_FAILED";
}

/** integrity の失敗の種類 */
type IntegrityFailure = "fetch" | "verification";

/**
 * integrity の失敗の種類
 *
 * NOTE: integrity の取得失敗と不一致は同じ CaVerifyFailed で、メッセージでしか
 * 区別できない。verify 側に専用のコードが入れば置き換える
 */
function integrityFailureOf(message: string): IntegrityFailure | undefined {
  if (message.includes("integrity fetch failed")) return "fetch";
  if (message.includes("integrity verification failed")) return "verification";
  return undefined;
}

/**
 * 失敗した target の Check
 *
 * verify は要素が見つからない場合も不一致 (計算値が空) として返すため、
 * 計算値が空なら要素が見つからない (TARGET_MISSING) とする
 */
const targetCheckIdOf = (
  failure: IntegrityFailure,
  { calculated }: FailedTarget,
): CheckId =>
  failure === "fetch" || calculated === ""
    ? "TARGET_MISSING"
    : "TARGET_DRIFTED";

function targetExtraOf(target: unknown): Extra {
  if (!isObject(target)) return {};
  return {
    targetType: stringOf(target.type),
    cssSelector: stringOf(target.cssSelector),
    expected: stringOf(target.integrity),
  };
}

/** integrity の失敗を、失敗した target ごとに分類する */
function integrityFindings(
  error: CaVerifyFailed,
  doc: NonNullable<Doc>,
  at: Extra,
): Finding[] | undefined {
  const failure = integrityFailureOf(error.message);
  if (!failure) return undefined;
  const targets: unknown[] = Array.isArray(doc.target) ? doc.target : [];
  const failed = failedTargetsOf(error.message);
  if (failed.length === 0) {
    const checkId = failure === "fetch" ? "TARGET_MISSING" : "TARGET_DRIFTED";
    return [finding(checkId, error.message, at)];
  }
  return failed.map((target) =>
    finding(targetCheckIdOf(failure, target), error.message, {
      ...at,
      targetIndex: target.index,
      ...targetExtraOf(targets[target.index]),
      ...(target.calculated && { actual: target.calculated }),
    }),
  );
}

/** ページの URL が allowedUrl に含まれなければ URL_NOT_ALLOWED を返す */
async function urlNotAllowed(
  error: CaVerifyFailed,
  doc: NonNullable<Doc>,
  url: string,
  at: Extra,
): Promise<Finding | undefined> {
  const allowedUrl = doc.allowedUrl as Parameters<typeof verifyAllowedUrl>[1];
  // NOTE: verify と同じく、URL を正規化してから評価する
  const pageUrl = URL.canParse(url) ? new URL(url).toString() : url;
  if (!allowedUrl || (await verifyAllowedUrl(pageUrl, allowedUrl))) {
    return undefined;
  }
  return finding("URL_NOT_ALLOWED", error.message, {
    ...at,
    expected: [allowedUrl].flat().join(", "),
    actual: pageUrl,
  });
}

async function classifyCaVerifyFailed(
  error: CaVerifyFailed,
  inner: unknown,
  url: string,
  at: Extra,
): Promise<Finding[]> {
  // 署名・期限の失敗 (内側が VcVerifyFailed)
  if (codeOf(inner) === VC_VERIFY_FAILED) {
    const jose = causeOf(inner);
    const checkId = joseCheckIdOf(jose);
    return [
      finding(checkId, error.message, {
        ...at,
        ...(checkId === "CA_EXPIRED" && {
          expiryKind: "exp",
          expiresAt: joseExpOf(jose),
        }),
        detail: messageOf(jose),
      }),
    ];
  }
  // 署名は検証済み。allowedUrl と integrity のどちらで失敗したかを判別する
  const doc = docOf(inner);
  if (!doc) return [finding("CA_VERIFY_FAILED", error.message, at)];
  const notAllowed = await urlNotAllowed(error, doc, url, at);
  if (notAllowed) return [notAllowed];
  return (
    integrityFindings(error, doc, at) ?? [
      finding("CA_VERIFY_FAILED", error.message, at),
    ]
  );
}

/** CA の検証失敗を分類する */
async function classifyCa(
  error: Error,
  caIndex: number,
  url: string,
): Promise<Finding[]> {
  const inner: unknown = "result" in error ? error.result : undefined;
  const at: Extra = {
    caIndex,
    caId: subjectIdOf(inner),
    errorCode: codeOf(error),
  };
  if (error instanceof CoreProfileNotFound) {
    return [
      finding("CA_ISSUER_NOT_FOUND", error.message, {
        ...at,
        expected: stringOf(docOf(inner)?.issuer),
      }),
    ];
  }
  if (error instanceof CaInvalid) return [classifyCaInvalid(error, inner, at)];
  if (error instanceof CaVerifyFailed) {
    return classifyCaVerifyFailed(error, inner, url, at);
  }
  return [unclassified(error, "cas", at)];
}

/**
 * 上流 (SP / OPS) の判定結果
 *
 * 上流の検証に失敗すると、その OP は CA の発行者の候補から外れる
 * (runVerificationPipeline は成功した SP / OPS の OP だけを CA の検証に用いる)。
 */
type Upstream = {
  findings: Finding[];
  /** 候補から外れた OP の ID */
  opIds: Set<string>;
  /** ID を特定できない OP を含む (取得失敗・署名の失敗など) */
  unknownOps: boolean;
};

const NO_UPSTREAM: Upstream = {
  findings: [],
  opIds: new Set(),
  unknownOps: false,
};

/** OPS (検証済み・検証失敗・復号失敗のいずれか) に含まれる OP の ID */
function opIdsIn(ops: unknown): Pick<Upstream, "opIds" | "unknownOps"> {
  const list = Array.isArray(ops)
    ? ops
    : isObject(ops) && Array.isArray(ops.result)
      ? ops.result
      : [];
  if (list.length === 0) return { opIds: new Set(), unknownOps: true };
  const ids = list.map((op: unknown) =>
    op instanceof OpVerifyFailed
      ? opIdOf(op)
      : isObject(op)
        ? subjectIdOf(op.core)
        : undefined,
  );
  return {
    opIds: new Set(ids.filter((id): id is string => id !== undefined)),
    unknownOps: ids.some((id) => id === undefined),
  };
}

/** VC のエラーのメッセージ。内側のエラー (jose など) があればそちらを示す */
const vcMessageOf = (error: unknown): string | undefined =>
  messageOf(causeOf(error)) ?? messageOf(error);

/**
 * SP の失敗の詳細 (下位のエラーメッセージ)
 *
 * SP のエラー自体のメッセージは概要のみ ("Website Profile verify failed" など) のため、
 * 取得失敗の原因や、失敗した WSP・OPS のメッセージを示す
 */
function spDetailOf(sp: Error): string | undefined {
  if (!isObject(sp) || !("result" in sp) || !isObject(sp.result)) {
    return undefined;
  }
  const { error, sites, originators } = sp.result;
  const messages = [
    messageOf(error),
    originators instanceof Error ? vcMessageOf(originators) : undefined,
    ...(Array.isArray(sites) ? sites : []).map((site, index) => {
      const message = site instanceof Error ? vcMessageOf(site) : undefined;
      return message && `sites[${index}]: ${message}`;
    }),
  ].filter((message): message is string => Boolean(message));
  return messages.length > 0 ? messages.join("\n") : undefined;
}

function spFindings(sp: Error, registryCount: number, now: Date): Finding[] {
  const detail = spDetailOf(sp);
  const at: Extra = { errorCode: codeOf(sp), ...(detail && { detail }) };
  if (sp instanceof UrlInvalid) return [finding("URL_INVALID", sp.message, at)];
  if (codeOf(sp) === SiteProfileFetchFailed.code) {
    return [finding("SP_FETCH_FAILED", sp.message, at)];
  }
  if (codeOf(sp) === SiteProfileFetchInvalid.code) {
    return [finding("SP_FETCH_INVALID", sp.message, at)];
  }
  if (sp instanceof SiteProfileInvalid) {
    return [finding("SP_INVALID", sp.message, at)];
  }
  if (sp instanceof SiteProfileVerifyFailed) {
    // 発信者の失敗なら、その原因を OP の Check として示す
    const originators = sp.result.originators;
    const findings =
      originators instanceof OpsVerifyFailed
        ? classifyOps(originators, "sp", registryCount, now)
        : [];
    return findings.length > 0
      ? findings
      : [finding("SP_VERIFY_FAILED", sp.message, at)];
  }
  return [unclassified(sp, "sp")];
}

function diagnoseSp(
  sp: CasMonitorVerificationResult["spResult"],
  registryCount: number,
  now: Date,
): Upstream {
  if (!(sp instanceof Error)) return NO_UPSTREAM;
  const originators =
    sp instanceof SiteProfileVerifyFailed || sp instanceof SiteProfileInvalid
      ? sp.result.originators
      : undefined;
  return {
    findings: spFindings(sp, registryCount, now),
    ...opIdsIn(originators),
  };
}

function opsFindings(ops: Error, registryCount: number, now: Date): Finding[] {
  if (codeOf(ops) === CredentialsFetchFailed.code) {
    return [
      finding("OPS_FETCH_FAILED", ops.message, { errorCode: codeOf(ops) }),
    ];
  }
  if (ops instanceof OpsInvalid) {
    return [finding("OPS_INVALID", ops.message, { errorCode: ops.code })];
  }
  if (ops instanceof OpsVerifyFailed) {
    return classifyOps(ops, "ops", registryCount, now);
  }
  return [unclassified(ops, "ops")];
}

function diagnoseOps(
  ops: CasMonitorVerificationResult["opsResult"],
  registryCount: number,
  now: Date,
): Upstream {
  if (!(ops instanceof Error)) return NO_UPSTREAM;
  return { findings: opsFindings(ops, registryCount, now), ...opIdsIn(ops) };
}

async function diagnoseCas(
  cas: CasMonitorVerificationResult["casResult"],
  url: string,
): Promise<Finding[]> {
  if (cas === null) return [];
  if (Array.isArray(cas)) {
    // NOTE: CAS が 0 件でも verifyCas は検証を通過させるため、ここで検出する
    return cas.length === 0
      ? [finding("CAS_NOT_FOUND", "No Content Attestation found")]
      : [];
  }
  if (cas instanceof UrlInvalid) return [finding("URL_INVALID", cas.message)];
  if (codeOf(cas) === CredentialsFetchFailed.code) {
    return [
      finding("CAS_FETCH_FAILED", cas.message, { errorCode: codeOf(cas) }),
    ];
  }
  if (cas instanceof CasVerifyFailed) {
    const results = await Promise.all(
      cas.result.map(({ attestation }, index) =>
        attestation instanceof Error
          ? classifyCa(attestation, index, url)
          : Promise.resolve([]),
      ),
    );
    return results.flat();
  }
  return [unclassified(cas, "cas")];
}

/** "$.originators[1].annotations[0]" から OP の位置を取り出す */
const opIndexOf = (at?: string): number | undefined => {
  const match = at?.match(/^\$\.originators\[(\d+)\]/);
  return match ? Number(match[1]) : undefined;
};

/**
 * 通知の発生箇所
 *
 * SP / OPS の検証にはレジストリの OP を先頭に連結しているため、その範囲を指す
 * 通知はレジストリ由来とする
 */
function problemStageOf(
  problem: StagedProblem,
  registryCount: number,
): Stage | undefined {
  if (problem.stage === undefined || problem.stage === "cas") {
    return problem.stage;
  }
  const opIndex = opIndexOf(problem.pointer);
  return opIndex !== undefined && opIndex < registryCount
    ? "registry"
    : problem.stage;
}

/** 検証中の通知を Check に対応付ける。対応する Check がない通知は無視する */
function diagnoseProblems(
  problems: StagedProblem[],
  registryCount: number,
): Finding[] {
  const entries = Object.entries(catalog) as [CheckId, CatalogEntry][];
  const seen = new Set<string>();
  return problems.flatMap((problem) => {
    const match = entries.find(
      ([, entry]) =>
        entry.source.kind === "problem" && entry.source.type === problem.type,
    );
    if (!match) return [];
    const [checkId, entry] = match;
    const stage = problemStageOf(problem, registryCount) ?? entry.stage;
    // NOTE: レジストリの OP は SP と OPS の両方に連結しているため、同じ通知が重複する
    const key = [problem.type, stage, problem.pointer, problem.title].join("|");
    if (seen.has(key)) return [];
    seen.add(key);
    return [
      finding(checkId, problem.title, {
        stage,
        ...(stage === "cas" && { caIndex: caIndexOf(problem.pointer) }),
        detail: problem.detail,
      }),
    ];
  });
}

/** SP の発信者 (SP の検証に失敗していても、発信者の検証結果を返す) */
function spOriginatorsOf(
  sp: CasMonitorVerificationResult["spResult"],
): unknown {
  if (
    sp instanceof SiteProfileVerifyFailed ||
    sp instanceof SiteProfileInvalid
  ) {
    return sp.result.originators;
  }
  return sp && !(sp instanceof Error) ? sp.originators : undefined;
}

/** 検証を通った CA の期限の接近。CA は validUntil を持たないため exp のみで判定する */
function expiringCas(
  cas: CasMonitorVerificationResult["casResult"],
  isExpiring: (expiresAt?: Date) => expiresAt is Date,
): Finding[] {
  const items = Array.isArray(cas)
    ? cas
    : cas instanceof CasVerifyFailed
      ? cas.result
      : [];
  return items.flatMap(({ attestation }, caIndex) => {
    if (!isVerifiedVc(attestation)) return [];
    const expiresAt = expOf(attestation);
    return isExpiring(expiresAt)
      ? [
          expiringFinding("CA_EXPIRING", expiresAt, {
            caIndex,
            caId: subjectIdOf(attestation),
            expiryKind: "exp",
          }),
        ]
      : [];
  });
}

/** 検証を通った VC のうち、期限が近いもの */
function diagnoseExpiring(
  result: CasMonitorVerificationResult,
  registryCount: number,
  now: Date,
  withinDays: number,
): Finding[] {
  const limit = now.getTime() + withinDays * 24 * 60 * 60 * 1000;
  const isExpiring = (expiresAt?: Date): expiresAt is Date =>
    expiresAt !== undefined &&
    expiresAt.getTime() > now.getTime() &&
    expiresAt.getTime() <= limit;

  // SP / OPS / CAS の検証に失敗していても、検証を通った要素は判定する
  const findings: Finding[] = [
    ...expiringOps(
      spOriginatorsOf(result.spResult),
      "sp",
      registryCount,
      isExpiring,
    ),
    ...expiringOps(result.opsResult, "ops", registryCount, isExpiring),
    ...expiringCas(result.casResult, isExpiring),
  ];

  // レジストリの OP は SP と OPS の両方に連結しているため重複を除く
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = [
      f.checkId,
      f.stage === "registry" ? "" : f.stage,
      f.opId,
      f.opElement,
      f.elementIndex,
      f.caIndex,
      f.expiryKind,
      f.expiresAt,
    ].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * CA の発行者が見つからない失敗に、その原因となった上流 (SP / OPS) の失敗を紐付ける
 *
 * CA の issuer が、検証に失敗して候補から外れた SP / OPS に含まれていれば、その
 * SP / OPS の失敗を原因とする。SP / OPS は全体で成否が決まるため、issuer 以外の
 * OP の失敗も原因に含む。OP の ID を特定できない SP / OPS は、含まれている可能性が
 * あるため原因の候補とする。どれにも当てはまらなければ、発行者がそもそも存在しない。
 */
function linkCauses(findings: Finding[], upstreams: Upstream[]): Finding[] {
  return findings.map((f) => {
    if (f.checkId !== "CA_ISSUER_NOT_FOUND") return f;
    const issuer = f.expected;
    const causes = upstreams
      .filter(
        (u) =>
          u.findings.length > 0 &&
          (u.unknownOps || (issuer !== undefined && u.opIds.has(issuer))),
      )
      .flatMap((u) => u.findings.map((cause) => cause.checkId));
    return causes.length > 0 ? { ...f, causedBy: [...new Set(causes)] } : f;
  });
}

/**
 * 重複した Finding を除く
 *
 * レジストリの OP は SP と OPS の両方に連結しているため、その失敗は両方から同じ
 * Finding として得られる。別の失敗をまとめないよう、detail (元のエラー) 以外の
 * すべての項目が一致するものだけを重複とみなす
 */
function uniqueFindings(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = JSON.stringify(
      Object.entries(f)
        .filter(([name, value]) => name !== "detail" && value !== undefined)
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 前提 (REGISTRY_OPS・URL・HTML) の判定。成立していれば undefined */
function diagnosePreconditions(
  result: CasMonitorVerificationResult,
): Finding | undefined {
  const registry = result.registryOpsResult;
  if (registry instanceof Error) {
    return finding("REGISTRY_OPS_INVALID", registry.message, {
      errorCode: codeOf(registry),
    });
  }
  const html = result.fetchHtmlResult;
  if (html instanceof UrlInvalid) {
    return finding("URL_INVALID", html.message, { errorCode: html.code });
  }
  if (html instanceof Error) {
    return finding("HTML_FETCH_FAILED", html.message, {
      errorCode: codeOf(html),
      actual:
        html instanceof HtmlFetchFailed && html.status !== undefined
          ? `HTTP ${html.status}`
          : undefined,
    });
  }
  return undefined;
}

/**
 * 検証結果を判定する
 *
 * 検証の失敗・通知・期限の接近を Check に対応付け、重大度と発生箇所の順に並べて返す。
 * 問題がなければ空配列を返す。
 *
 * @param result runVerificationPipeline() の結果
 * @param context 判定に用いる URL・通知・時刻
 */
export async function diagnose(
  result: CasMonitorVerificationResult,
  context: DiagnoseContext,
): Promise<Finding[]> {
  const now = context.now ?? new Date();
  const withinDays = context.expiringWithinDays ?? DEFAULT_EXPIRING_WITHIN_DAYS;

  // 前提が成立しなければ以降の段階は実行されていない (null) ため、ここで打ち切る
  const precondition = diagnosePreconditions(result);
  if (precondition) return [precondition];

  const registry = result.registryOpsResult;
  const registryCount =
    registry && !(registry instanceof Error) ? registry.ops.length : 0;
  const sp = diagnoseSp(result.spResult, registryCount, now);
  const ops = diagnoseOps(result.opsResult, registryCount, now);
  const findings = linkCauses(
    [
      ...sp.findings,
      ...ops.findings,
      ...(await diagnoseCas(result.casResult, context.url)),
      ...diagnoseProblems(context.problems ?? [], registryCount),
      ...diagnoseExpiring(result, registryCount, now, withinDays),
    ],
    [sp, ops],
  );

  return uniqueFindings(findings).sort(
    (a, b) =>
      severityOrder[a.severity] - severityOrder[b.severity] ||
      stageOrder[a.stage] - stageOrder[b.stage],
  );
}

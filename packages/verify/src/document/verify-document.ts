import type {
  ContentAttestationSet,
  OriginatorProfileSet,
  SiteProfile,
} from "@originator-profile/model";
import type { VcValidatorFactory } from "@originator-profile/securing-mechanism";
import { CasVerifyFailed, verifyCas } from "../content-attestation-set";
import type { VerifyIntegrity } from "../integrity";
import type { Logger } from "../logger";
import {
  OpsInvalid,
  OpsVerifier,
  OpsVerifyFailed,
} from "../originator-profile-set";
import type { OriginatorsOutcome, Registry } from "../registry";
import { collectProblems } from "../result/collect-problems";
import {
  convertCas,
  convertOps,
  coreProfilesOf,
  createCollector,
  type CasPayload,
  type Collector,
  type OriginatorPayload,
} from "../result/convert";
import {
  timeBoundaryOf,
  type InputSource,
  type PresentationRange,
  type VerificationMetadata,
} from "../result/metadata";
import { pointer } from "../result/pointer";
import { toProblemDetails } from "../result/to-problem-details";
import type { VerificationResult } from "../result/types";
import {
  verifyPresentedOriginators,
  type PresentedOriginators,
} from "./presented-originators";

/** 文書が置かれているフレームの種類 */
export type FrameType = "outermost_frame" | "sub_frame" | "fenced_frame";

/** 検証対象の文書 */
export type VerificationTarget = {
  /** 文書に設置された Originator Profile Set */
  ops: OriginatorProfileSet;
  /** 文書に設置された Content Attestation Set */
  cas: ContentAttestationSet;
  /** 文書の URL */
  url: string;
  /** 文書が置かれているフレームの種類 */
  frameType: FrameType;
  /** 文書内の Target Integrity 検証器 */
  verifyIntegrity: VerifyIntegrity;
};

/** 文書の検証結果に含まれる復号ペイロード */
export type DocumentOutcome<Target extends VerificationTarget> = {
  /** 検証対象の文書 */
  target: Target;
  /** 発信者ごとの復号ペイロード */
  originators: OriginatorPayload[];
  /**
   * 提示対象を絞り込んだ検証で、Site Profile の発信者から探した発信者の復号ペイロード
   *
   * Site Profile の originators と同じ件数で、範囲外の要素は `{ core: null }`
   */
  siteOriginators?: OriginatorPayload[];
  /** Content Attestation の復号ペイロード */
  cas: CasPayload[];
};

/**
 * 文書の検証のカテゴリー
 *
 * - `ca-vc`: CA の VC 検証 (image データ型を除く)
 * - `allowed-url`: allowedUrl の検証
 * - `content-integrity`: Content Integrity Descriptor の検証
 * - `originator-ops`: 発行者の OP を含む OPS の検証
 * - `image`: image データ型の検証
 *
 * @see https://docs.originator-profile.org/ja/opb/verifier-processing-model/content-attestation-set/
 */
export type VerificationCategory =
  | "ca-vc"
  | "allowed-url"
  | "content-integrity"
  | "originator-ops"
  | "image";

/**
 * verifyDocument が適用する検証のカテゴリー
 *
 * NOTE: image データ型は検証するが、移行期間中は失敗を警告にとどめて結果の状態に
 * 反映しないため、範囲に含めない
 */
const documentScope: VerificationCategory[] = [
  "ca-vc",
  "allowed-url",
  "content-integrity",
  "originator-ops",
];

/** 提示対象を絞り込む前に、共有の発信者の失敗で終えたときの検証範囲 */
const unresolvedRange: PresentationRange = {
  basis: "presentation",
  opIds: [],
  pointers: [],
};

/** 文書の検証結果が併せて持つ情報 */
export type DocumentVerificationMetadata =
  VerificationMetadata<VerificationCategory>;

/** 文書の検証結果 */
export type DocumentVerificationResult<Target extends VerificationTarget> =
  VerificationResult<DocumentOutcome<Target>> & DocumentVerificationMetadata;

/** 検証に用いた入力の出所 */
const inputRangeOf = (
  shared: SharedOriginators,
  url: string,
): InputSource[] => [
  { kind: "registry" },
  ...(shared.site ? [{ kind: "site-profile" } as const] : []),
  { kind: "document", url },
];

/**
 * 検証済みの共有の発信者
 *
 * 文書をまたいで用いてよい発信者の検証結果。
 */
export type SharedOriginators = {
  /** レジストリの検証結果 ({@link verifyRegistry}) */
  registry: VerificationResult<OriginatorsOutcome>;
  /**
   * トップレベル文書のオリジンの Web サイトの検証結果 ({@link verifyWebsite})。
   * トップレベル文書の検証にだけ用いる
   */
  site?: VerificationResult<OriginatorsOutcome>;
};

/**
 * 文書の検証
 *
 * 検証済みの共有の発信者と、その文書に設置された Originator Profile Set を用いて
 * 文書の Content Attestation Set を検証する。共有の発信者は検証し直さず、文書の
 * OPS だけを検証する。他の文書に設置された OPS は用いない。
 *
 * 結果はその文書の OPS と CAS の分だけを含み、共有の発信者は含まない。どの共有の
 * 発信者を用いたかは `inputRange` が示す。
 *
 * `presentation` を指定すると、提示する CA の検証に必要な発信者だけを検証する。
 * 文書の OPS は CA の発行者を起点にたどれる範囲に絞り、範囲外の要素は
 * `{ core: null }` になる。Site Profile を渡すと、文書の側で見つからない発行者を
 * その発信者から探し、結果を `siteOriginators` に含める。
 *
 * @param target 検証対象の文書
 * @param options レジストリ・共有の発信者・バリデーター・ロガー
 * @returns 検証結果。復号できたペイロードは status によらず outcome に含まれる
 * @throws {TypeError} トップレベル文書でない文書に Web サイトの発信者を渡した。
 * または、Web サイトの検証結果なしに Site Profile を渡した
 *
 * @example
 * ```ts
 * const shared = { registry: await verifyRegistry(registry) };
 * const result = await verifyDocument(target, { registry, shared });
 * result.outcome?.cas; // Content Attestation の復号ペイロード
 * if (!result.status) result.errors; // 検証失敗の理由
 * ```
 */
export async function verifyDocument<
  Target extends VerificationTarget = VerificationTarget,
>(
  target: Target,
  options: {
    /** Core Profile 発行者のレジストリ。文書の OPS の Core Profile の検証に用いる */
    registry: Registry;
    /** 検証済みの共有の発信者 */
    shared: SharedOriginators;
    /** バリデーター */
    validator?: VcValidatorFactory;
    /** ロガー (デフォルト: `console`) */
    logger?: Logger;
    /** 提示対象による絞り込み */
    presentation?: {
      /**
       * 文書の側で見つからない発行者を探す Site Profile。`shared.site` の検証に
       * 用いたものと同じでなければならない
       */
      siteProfile?: SiteProfile;
    };
  },
): Promise<DocumentVerificationResult<Target>> {
  const { registry, shared, validator, logger, presentation } = options;
  assertSiteProfileUse(target, shared, presentation);

  const verifiedAt = new Date().toISOString();
  const { logger: collecting, warnings, info } = collectProblems(logger);
  const collect = createCollector();
  const results = [shared.registry, ...(shared.site ? [shared.site] : [])];
  const trusted = results.flatMap(({ outcome }) => outcome?.originators ?? []);
  const failed = results.find(({ status }) => !status);

  const inputRange = inputRangeOf(shared, target.url);
  const metadata = (range?: PresentationRange) => ({
    verifiedAt,
    // NOTE: 結果は共有の発信者の VC にも依存するため、その有効期間も境界に含める
    validUntil: timeBoundaryOf(
      [
        ...results.flatMap(({ securingResults }) => securingResults),
        ...collect.securingResults,
      ],
      verifiedAt,
    ),
    scope: documentScope,
    inputRange,
    ...(range && { range }),
  });

  if (failed) {
    return {
      status: false,
      outcome: { target, originators: [], cas: [] },
      securingResults: [],
      warnings,
      info,
      // 共有の発信者の中を指す問題は、この結果の outcome を指さないため除く
      errors: (failed.errors ?? []).filter(({ pointer: at }) => !at),
      ...metadata(presentation && unresolvedRange),
    };
  }

  const { payloads, verified, error, range } = await verifyOriginatorsOf(
    target,
    { registry, shared, trusted, presentation },
    { validator, logger: collecting },
    collect,
  );

  if (error) {
    return {
      status: false,
      outcome: { target, ...payloads, cas: [] },
      securingResults: collect.securingResults,
      warnings,
      info,
      errors: [toProblemDetails(error), ...collect.errors],
      ...metadata(range),
    };
  }

  const cas = await verifyCas(
    target.cas,
    [...coreProfilesOf(trusted), ...verified],
    target.url,
    target.verifyIntegrity,
    validator,
    collecting,
    pointer(),
  );

  const outcome: DocumentOutcome<Target> = {
    target,
    ...payloads,
    cas: convertCas(
      cas instanceof CasVerifyFailed ? cas.result : cas,
      pointer(),
      collect,
    ),
  };

  return cas instanceof CasVerifyFailed
    ? {
        status: false,
        outcome,
        securingResults: collect.securingResults,
        warnings,
        info,
        errors: [toProblemDetails(cas, pointer("cas")), ...collect.errors],
        ...metadata(range),
      }
    : {
        status: true,
        outcome,
        securingResults: collect.securingResults,
        warnings,
        info,
        ...metadata(range),
      };
}

/**
 * Site Profile を用いてよい文書か確かめる
 * @throws {TypeError} 用いてはならない
 */
function assertSiteProfileUse(
  target: VerificationTarget,
  shared: SharedOriginators,
  presentation?: { siteProfile?: SiteProfile },
) {
  // NOTE: サブフレーム中のコンテンツの検証にトップレベル文書の SP を用いてはならない
  // see https://docs.originator-profile.org/ja/opb/verifier-processing-model/site-profile/
  if (shared.site && target.frameType !== "outermost_frame") {
    throw new TypeError(
      "Site Profile originators must not be used for documents in sub frames",
    );
  }
  if (presentation?.siteProfile && !shared.site) {
    throw new TypeError(
      "Site Profile must be passed with the result of its verification",
    );
  }
}

/** 文書の検証に用いる発信者を検証する */
async function verifyOriginatorsOf(
  target: VerificationTarget,
  context: {
    registry: Registry;
    shared: SharedOriginators;
    trusted: OriginatorPayload[];
    presentation?: { siteProfile?: SiteProfile };
  },
  options: { validator?: VcValidatorFactory; logger: Logger },
  collect: Collector,
) {
  const { registry, shared, trusted, presentation } = context;
  const { originators, siteOriginators, ...rest } = presentation
    ? await verifyPresentedOriginators(
        target,
        presentation.siteProfile,
        registry,
        shared,
        trusted,
        options,
        collect,
      )
    : await verifyAllOriginators(target, registry, trusted, options, collect);
  return {
    payloads: { originators, ...(siteOriginators && { siteOriginators }) },
    ...rest,
  };
}

/** 文書の OPS をすべて検証する */
async function verifyAllOriginators(
  target: VerificationTarget,
  registry: Registry,
  trusted: OriginatorPayload[],
  options: { validator?: VcValidatorFactory; logger: Logger },
  collect: Collector,
): Promise<Omit<PresentedOriginators, "range"> & { range?: undefined }> {
  const verifiedOps = await OpsVerifier(
    target.ops,
    registry.keys,
    registry.issuer,
    { ...options, trusted },
  )();
  const originators = convertOps(verifiedOps, collect);
  if (
    verifiedOps instanceof OpsInvalid ||
    verifiedOps instanceof OpsVerifyFailed
  ) {
    return { originators, verified: [], error: verifiedOps };
  }
  return { originators, verified: verifiedOps };
}

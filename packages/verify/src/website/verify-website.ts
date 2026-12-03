import { selectByLocale } from "@originator-profile/core";
import type { SiteProfile, WebsiteProfile } from "@originator-profile/model";
import {
  JwtVcDecoder,
  type UnverifiedJwtVc,
  type VcValidatorFactory,
} from "@originator-profile/securing-mechanism";
import type { Logger } from "../logger";
import { decodeOps } from "../originator-profile-set/decode-ops";
import {
  CoreProfileNotFound,
  OpsInvalid,
} from "../originator-profile-set/errors";
import { verifyAnnotationIssuerAccreditation } from "../originator-profile-set/issuer-accreditation";
import {
  isVerifiedOps,
  opsClosureOf,
  opsVerifyFailedOf,
  verifyOpsAt,
} from "../originator-profile-set/verify-ops-at";
import {
  verifyRegistry,
  type OriginatorsOutcome,
  type Registry,
} from "../registry";
import { collectProblems } from "../result/collect-problems";
import {
  convertOps,
  convertVc,
  coreProfilesOf,
  createCollector,
  type Collector,
  type OriginatorPayload,
} from "../result/convert";
import { convertOpsAt } from "../result/convert-range";
import {
  timeBoundaryOf,
  type PresentationRange,
  type VerificationMetadata,
} from "../result/metadata";
import { pointer } from "../result/pointer";
import { toProblemDetails } from "../result/to-problem-details";
import type { VerificationResult } from "../result/types";
import {
  SiteProfileInvalid,
  SiteProfileVerifyFailed,
  SpVerifier,
} from "../site-profile";
import {
  verifyWebsiteProfile,
  websiteProfileSourcesOf,
} from "../site-profile/verify-website-profile";

/** Web サイトの検証結果に含まれる復号ペイロード */
export type WebsiteOutcome = {
  /** 発信者ごとの復号ペイロード */
  originators: OriginatorPayload[];
  /**
   * Website Profile の復号ペイロード
   *
   * 復号できなかった要素と、提示対象による絞り込みで検証しなかった要素は null
   */
  sites: (WebsiteProfile | null)[];
};

/**
 * Web サイトの検証のカテゴリー
 *
 * - `sp-vc`: sites と originators の VC 検証 (image データ型を除く)
 * - `allowed-origin`: allowedOrigin の検証
 * - `image`: image データ型の検証
 *
 * @see https://docs.originator-profile.org/ja/opb/verifier-processing-model/site-profile/
 */
export type WebsiteVerificationCategory = "sp-vc" | "allowed-origin" | "image";

/** Web サイトの検証結果 */
export type WebsiteVerificationResult = VerificationResult<WebsiteOutcome> &
  VerificationMetadata<WebsiteVerificationCategory>;

/**
 * 適用する検証のカテゴリー
 *
 * NOTE: image データ型は検証するが、移行期間中は失敗を警告にとどめて結果の状態に
 * 反映しないため、範囲に含めない
 */
const scopeOf = (verifyOrigin: boolean): WebsiteVerificationCategory[] =>
  verifyOrigin ? ["sp-vc", "allowed-origin"] : ["sp-vc"];

/** 提示対象を絞り込んだ Site Profile の検証の結果 */
type PresentedSite = {
  outcome: WebsiteOutcome;
  error?: Error;
  range: PresentationRange;
};

/**
 * 提示する Website Profile と、その検証に必要な発信者だけを検証する
 *
 * Website Profile を言語で 1 件選び、その発行者を起点とする発信者の範囲を検証する。
 * 選ばなかった Website Profile と範囲外の発信者は検証せず、outcome ではそれぞれ
 * null と `{ core: null }` になる。範囲外の要素も復号はし、復号できなければ
 * 全体を失敗とする。
 *
 * NOTE: 検証前のペイロードの言語で選び、検証に失敗しても他の Website Profile に
 * 移らない。検証範囲は検証を開始する時点で定まり、検証の結果によって変わらない
 */
async function verifyPresentedSite(
  sp: SiteProfile,
  origin: URL["origin"],
  registry: Registry,
  trusted: OriginatorPayload[],
  language: string,
  options: {
    verifyOrigin: boolean;
    validator?: VcValidatorFactory;
    logger: Logger;
  },
  collect: Collector,
): Promise<PresentedSite> {
  const { validator, logger } = options;
  const range: PresentationRange = {
    basis: "presentation",
    opIds: [],
    pointers: [],
    language,
  };
  const unverified = () => sp.originators.map(() => ({ core: null }));
  const invalid = (message: string): SiteProfileInvalid =>
    new SiteProfileInvalid(message, { originators: [], sites: [] });

  const sources = websiteProfileSourcesOf(sp);
  if (sources.length === 0) {
    return {
      outcome: { originators: unverified(), sites: [] },
      error: invalid("No Website Profile found"),
      range,
    };
  }
  const decodedWsps = sources.map(JwtVcDecoder<WebsiteProfile>());
  const undecodable = decodedWsps.flatMap((wsp, index) =>
    wsp instanceof Error ? [`sites[${index}]`] : [],
  );
  if (undecodable.length > 0) {
    return {
      outcome: { originators: unverified(), sites: sources.map(() => null) },
      error: invalid(`Website Profile invalid (${undecodable.join(", ")})`),
      range,
    };
  }
  const decodedOps = decodeOps(sp.originators);
  if (decodedOps instanceof OpsInvalid) {
    return {
      outcome: { originators: convertOps(decodedOps, collect), sites: [] },
      error: new SiteProfileInvalid("Originator Profile Set invalid", {
        originators: decodedOps,
        sites: [],
      }),
      range,
    };
  }

  const wsps = decodedWsps as UnverifiedJwtVc<WebsiteProfile>[];
  const selected = selectByLocale(
    wsps.map(({ doc }) => doc),
    { locale: language },
  );
  const index = wsps.findIndex(({ doc }) => doc === selected);
  const wsp = wsps[index];
  const indices = opsClosureOf(decodedOps, [wsp.doc.issuer]);
  range.opIds = [wsp.doc.issuer];
  range.pointers = [
    ...indices.map((i) => pointer("originators", i)),
    pointer("sites", index),
  ];

  const results = await verifyOpsAt(
    decodedOps,
    indices,
    registry.keys,
    registry.issuer,
    { validator, logger, trusted },
  );
  const originators = () =>
    convertOpsAt(results, indices, decodedOps.length, "originators", collect);
  if (!isVerifiedOps(results)) {
    const failure = opsVerifyFailedOf(results, indices);
    collect.errors.push(toProblemDetails(failure, pointer("originators")));
    return {
      outcome: { originators: originators(), sites: [] },
      error: new SiteProfileVerifyFailed(
        "Originator Profile Set verify failed",
        { originators: failure, sites: [] },
      ),
      range,
    };
  }
  verifyAnnotationIssuerAccreditation(
    results,
    registry.issuer,
    logger,
    trusted,
    { indices },
  );

  const verifiedWsp = await verifyWebsiteProfile(
    wsp,
    index,
    [...coreProfilesOf(trusted), ...results],
    origin,
    options,
  );
  const outcome: WebsiteOutcome = {
    originators: originators(),
    sites: sources.map((_, i) =>
      i === index
        ? convertVc<WebsiteProfile>(verifiedWsp, pointer("sites", i), collect)
        : null,
    ),
  };
  if (verifiedWsp instanceof CoreProfileNotFound) {
    return {
      outcome,
      error: invalid("Appropriate Core Profile not found"),
      range,
    };
  }
  if (verifiedWsp instanceof Error) {
    return {
      outcome,
      error: new SiteProfileVerifyFailed("Website Profile verify failed", {
        originators: results,
        sites: [],
      }),
      range,
    };
  }
  return { outcome, range };
}

/**
 * Web サイトの検証
 *
 * サイトが提示する Site Profile とレジストリを用いて、指定した origin の
 * サイトを誰が運営しているものとして確認できるかを検証する。
 *
 * 結果の originators は Site Profile の発信者だけを含み、レジストリの発信者は
 * 含まない。
 *
 * @param origin 検証対象のサイトを識別する RFC 6454 オリジン
 * @param options Site Profile・レジストリ・オリジン検証の可否・バリデーター・ロガー
 * @returns 検証結果。復号できたペイロードは status によらず outcome に含まれる
 *
 * @example
 * ```ts
 * const result = await verifyWebsite(location.origin, { siteProfile, registry });
 * result.outcome?.sites;  // Website Profile の復号ペイロード
 * if (!result.status) result.errors;  // 検証失敗の理由
 * ```
 */
export async function verifyWebsite(
  origin: URL["origin"],
  options: {
    /** サイトが提示する Site Profile */
    siteProfile: SiteProfile;
    /** Core Profile 発行者のレジストリ */
    registry: Registry;
    /**
     * レジストリの検証結果 ({@link verifyRegistry})。省略するとレジストリを検証する。
     * 検証に失敗していれば、Web サイトの検証も失敗とする
     */
    verifiedRegistry?: VerificationResult<OriginatorsOutcome>;
    /** WSP が提示された Web サイトの origin との一致性検証の可否 (デフォルト: 有効) */
    verifyOrigin?: boolean;
    /** バリデーター */
    validator?: VcValidatorFactory;
    /** ロガー (デフォルト: `console`) */
    logger?: Logger;
    /**
     * 提示対象による絞り込み。指定すると、言語で選んだ Website Profile と、
     * その検証に必要な発信者だけを検証する
     */
    presentation?: {
      /** Website Profile の選択に用いる言語 */
      language: string;
    };
  },
): Promise<WebsiteVerificationResult> {
  const verifiedAt = new Date().toISOString();
  const {
    siteProfile,
    registry,
    logger,
    verifiedRegistry: _,
    presentation,
    ...verifierOptions
  } = options;
  const verifiedRegistry =
    options.verifiedRegistry ??
    (await verifyRegistry(registry, { validator: options.validator, logger }));
  const { logger: collecting, warnings, info } = collectProblems(logger);
  const collect = createCollector();
  const metadata = (
    range?: PresentationRange,
  ): VerificationMetadata<WebsiteVerificationCategory> => ({
    verifiedAt,
    // NOTE: 結果はレジストリの VC にも依存するため、その有効期間も境界に含める
    validUntil: timeBoundaryOf(
      [...verifiedRegistry.securingResults, ...collect.securingResults],
      verifiedAt,
    ),
    scope: scopeOf(options.verifyOrigin ?? true),
    inputRange: [{ kind: "registry" }, { kind: "site-profile" }],
    ...(range && { range }),
  });

  if (!verifiedRegistry.status) {
    return {
      status: false,
      securingResults: [],
      warnings,
      info,
      // レジストリの中を指す問題は、この結果の outcome を指さないため除く
      errors: verifiedRegistry.errors.filter(({ pointer: at }) => !at),
      ...metadata(
        presentation && {
          basis: "presentation",
          opIds: [],
          pointers: [],
          language: presentation.language,
        },
      ),
    };
  }

  if (presentation) {
    const { outcome, error, range } = await verifyPresentedSite(
      siteProfile,
      origin,
      registry,
      verifiedRegistry.outcome.originators,
      presentation.language,
      {
        verifyOrigin: verifierOptions.verifyOrigin ?? true,
        validator: verifierOptions.validator,
        logger: collecting,
      },
      collect,
    );
    return error
      ? {
          status: false,
          outcome,
          securingResults: collect.securingResults,
          warnings,
          info,
          errors: [toProblemDetails(error), ...collect.errors],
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

  const verifySp = SpVerifier(
    siteProfile,
    registry.keys,
    registry.issuer,
    origin,
    {
      ...verifierOptions,
      logger: collecting,
      trusted: verifiedRegistry.outcome.originators,
    },
  );

  const verified = await verifySp();
  const failed = verified instanceof Error;
  const sp = failed ? verified.result : verified;

  const outcome: WebsiteOutcome = {
    originators: convertOps(sp.originators, collect),
    sites: sp.sites.map((site, index) =>
      convertVc<WebsiteProfile>(site, pointer("sites", index), collect),
    ),
  };

  return failed
    ? {
        status: false,
        outcome,
        securingResults: collect.securingResults,
        warnings,
        info,
        errors: [toProblemDetails(verified), ...collect.errors],
        ...metadata(),
      }
    : {
        status: true,
        outcome,
        securingResults: collect.securingResults,
        warnings,
        info,
        ...metadata(),
      };
}

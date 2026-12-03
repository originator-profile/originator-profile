import type {
  CoreProfile,
  OriginatorProfileSet,
  SiteProfile,
} from "@originator-profile/model";
import type { VcValidatorFactory } from "@originator-profile/securing-mechanism";
import type { Logger } from "../logger";
import { decodeOps } from "../originator-profile-set/decode-ops";
import { OpsInvalid } from "../originator-profile-set/errors";
import { verifyAnnotationIssuerAccreditation } from "../originator-profile-set/issuer-accreditation";
import type { DecodedOps } from "../originator-profile-set/types";
import {
  isVerifiedOps,
  opsClosureOf,
  opsVerifyFailedOf,
  verifyOpsAt,
} from "../originator-profile-set/verify-ops-at";
import type { Registry } from "../registry";
import {
  convertOps,
  type Collector,
  type OriginatorPayload,
} from "../result/convert";
import { convertOpsAt } from "../result/convert-range";
import type { PresentationRange } from "../result/metadata";
import { pointer } from "../result/pointer";
import { toProblemDetails } from "../result/to-problem-details";
import { caIssuersOf } from "./ca-issuers";
import { unresolvedIssuersOf } from "./unresolved-issuers";
import type { SharedOriginators, VerificationTarget } from "./verify-document";

/** 提示対象を絞り込んで発信者を検証した結果 */
export type PresentedOriginators = {
  /** 文書の OPS の復号ペイロード。範囲外は `{ core: null }` */
  originators: OriginatorPayload[];
  /** Site Profile の発信者の復号ペイロード。範囲外は `{ core: null }` */
  siteOriginators?: OriginatorPayload[];
  /** CA の検証に用いる、範囲内の検証済みの発信者 */
  verified: { core: { doc: CoreProfile } }[];
  /** 検証に失敗した理由 */
  error?: Error;
  range: PresentationRange;
};

type Options = {
  validator?: VcValidatorFactory;
  logger: Logger;
};

/** 範囲を絞り込んで検証した OPS */
type RangeVerification =
  | {
      payloads: OriginatorPayload[];
      verified: { core: { doc: CoreProfile } }[];
      indices: number[];
    }
  | { payloads: OriginatorPayload[]; error: Error };

const unverified = (ops: OriginatorProfileSet): OriginatorPayload[] =>
  ops.map(() => ({ core: null }));

/**
 * 復号済みの OPS のうち、起点からたどれる範囲を検証する
 * @param base 位置を指す JSONPath の基点のプロパティ
 */
async function verifyRange(
  decoded: DecodedOps,
  seeds: string[],
  base: string,
  registry: Registry,
  trusted: OriginatorPayload[],
  options: Options,
  collect: Collector,
): Promise<RangeVerification> {
  const { logger } = options;
  const indices = opsClosureOf(decoded, seeds);
  const results = await verifyOpsAt(
    decoded,
    indices,
    registry.keys,
    registry.issuer,
    { ...options, trusted, base },
  );
  const payloads = () =>
    convertOpsAt(results, indices, decoded.length, base, collect);
  if (!isVerifiedOps(results)) {
    const error = opsVerifyFailedOf(results, indices);
    collect.errors.push(toProblemDetails(error, pointer(base)));
    return { payloads: payloads(), error };
  }
  verifyAnnotationIssuerAccreditation(
    results,
    registry.issuer,
    logger,
    trusted,
    {
      indices,
      base,
    },
  );
  return { payloads: payloads(), verified: results, indices };
}

/**
 * Site Profile の発信者のうち、文書の側で見つからない発行者からたどれる範囲を
 * 検証する
 */
async function verifySiteRange(
  target: VerificationTarget,
  siteProfile: SiteProfile,
  registry: Registry,
  shared: SharedOriginators,
  trusted: OriginatorPayload[],
  options: Options,
  collect: Collector,
): Promise<RangeVerification> {
  const decoded = decodeOps(siteProfile.originators);
  if (decoded instanceof OpsInvalid) {
    collect.errors.push(toProblemDetails(decoded, pointer("siteOriginators")));
    return { payloads: unverified(siteProfile.originators), error: decoded };
  }
  return await verifyRange(
    decoded,
    unresolvedIssuersOf(target, shared),
    "siteOriginators",
    registry,
    trusted,
    options,
    collect,
  );
}

/** Site Profile を渡さなかったときの、その発信者の検証 */
const noSite = { payloads: [], verified: [], indices: [] };

const pointersOf = (base: string, { indices }: { indices: number[] }) =>
  indices.map((index) => pointer(base, index));

/**
 * 提示する CA の検証に必要な発信者だけを検証する
 *
 * 文書の OPS は、CA の発行者を起点に PA・WMP の発行者をたどった範囲を検証する。
 * Site Profile を渡すと、文書の側で見つからない発行者 ({@link unresolvedIssuersOf})
 * を起点に、その発信者の範囲も検証する。
 */
export async function verifyPresentedOriginators(
  target: VerificationTarget,
  siteProfile: SiteProfile | undefined,
  registry: Registry,
  shared: SharedOriginators,
  trusted: OriginatorPayload[],
  options: Options,
  collect: Collector,
): Promise<PresentedOriginators> {
  const seeds = caIssuersOf(target.cas);
  const range: PresentationRange = {
    basis: "presentation",
    opIds: seeds,
    pointers: [],
  };
  const decoded = decodeOps(target.ops);
  if (decoded instanceof OpsInvalid) {
    return {
      originators: convertOps(decoded, collect),
      verified: [],
      error: decoded,
      range,
    };
  }

  const site =
    siteProfile &&
    (await verifySiteRange(
      target,
      siteProfile,
      registry,
      shared,
      trusted,
      options,
      collect,
    ));
  if (site && "error" in site) {
    return {
      originators: unverified(target.ops),
      siteOriginators: site.payloads,
      verified: [],
      error: site.error,
      range,
    };
  }
  const siteOriginators = site?.payloads;
  const verifiedSite = site ?? noSite;

  const document = await verifyRange(
    decoded,
    seeds,
    "originators",
    registry,
    [...trusted, ...verifiedSite.payloads],
    options,
    collect,
  );
  if ("error" in document) {
    return {
      originators: document.payloads,
      siteOriginators,
      verified: [],
      error: document.error,
      range,
    };
  }
  range.pointers = [
    ...pointersOf("originators", document),
    ...pointersOf("siteOriginators", verifiedSite),
  ];
  return {
    originators: document.payloads,
    siteOriginators,
    verified: [...verifiedSite.verified, ...document.verified],
    range,
  };
}

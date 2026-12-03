import { LocalKeys } from "@originator-profile/cryptography";
import {
  AllowedOrigin,
  CoreProfile,
  SiteProfile,
  WebsiteProfile,
} from "@originator-profile/model";
import {
  JwtVcVerifier,
  type JwtVcVerificationResult,
  type UnverifiedJwtVc,
  type VcValidatorFactory,
} from "@originator-profile/securing-mechanism";
import { verifyImageDigestSri } from "../integrity";
import type { Logger } from "../logger";
import { CoreProfileNotFound } from "../originator-profile-set/errors";
import { pointer } from "../result/pointer";
import { verifyAllowedOrigin } from "../verify-allowed-origin";

/** Site Profile が含む Website Profile の原文 */
export const websiteProfileSourcesOf = (sp: SiteProfile): string[] =>
  // NOTE: 2026-11-01 まで後方互換性のため、sitesが存在しない場合はcredentialを使用
  sp.sites || (sp.credential ? [sp.credential] : []);

/**
 * 復号済みの Website Profile の検証
 * @param decodedWsp 復号済みの Website Profile
 * @param index sites の中のインデックス
 * @param cps 発行者の Core Profile の引き先 (検証済みのもの)
 * @param origin 提示するWebサイトを識別するための RFC 6454 オリジン
 * @param options オリジン検証の可否・バリデーター・ロガー
 */
export async function verifyWebsiteProfile(
  decodedWsp: UnverifiedJwtVc<WebsiteProfile>,
  index: number,
  cps: { core: { doc: CoreProfile } }[],
  origin: URL["origin"],
  options: {
    verifyOrigin: boolean;
    validator?: VcValidatorFactory;
    logger: Logger;
  },
): Promise<
  | JwtVcVerificationResult<WebsiteProfile>
  | CoreProfileNotFound<WebsiteProfile>
  | Error
> {
  const { verifyOrigin, validator, logger } = options;
  const wspIssuer = decodedWsp.doc.issuer;
  const cp = cps.find((op) => op.core.doc.credentialSubject.id === wspIssuer);
  if (!cp) {
    return new CoreProfileNotFound<WebsiteProfile>(
      `Missing Core Profile (${wspIssuer})`,
      decodedWsp,
    );
  }

  const verifyWsp = JwtVcVerifier<WebsiteProfile>(
    LocalKeys(cp.core.doc.credentialSubject.jwks),
    cp.core.doc.credentialSubject.id,
    validator?.(WebsiteProfile),
  );

  const verified = await verifyWsp(decodedWsp.source);
  if (verified instanceof Error) {
    return verified;
  }

  if (verifyOrigin) {
    const allowedOrigin =
      "allowedOrigin" in verified.doc.credentialSubject
        ? (verified.doc.credentialSubject.allowedOrigin as AllowedOrigin)
        : verified.doc.credentialSubject.url; // NOTE: 後方互換性のため 2026-10-01 まで url プロパティを許容

    if (!verifyAllowedOrigin(origin, allowedOrigin)) {
      return new Error("Origin not allowed");
    }
  }

  await verifyImageDigestSri(verified.doc.credentialSubject.image, {
    logger,
    at: pointer("sites", index),
  });

  return verified;
}

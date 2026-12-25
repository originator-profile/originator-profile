import {
  IssuerAccreditation,
  JapaneseExistencePA,
  ProfileAnnotation,
  ProfileAnnotationIssuerRegistration,
} from "@originator-profile/model";
import type {
  UnverifiedJwtVc,
  VcValidatorFactory,
  VerifiedJwtVc,
} from "@originator-profile/securing-mechanism";
import { z } from "zod";
import { verifyImageDigestSri } from "../integrity";
import { type MappedKeys } from "../keys";
import type { Logger } from "../logger";
import { childPointer } from "../result/pointer";
import { CertificateExpired, CertificateNotSupported } from "./errors";
import { OpVerifier } from "./op-verifier";
import type { Certificate } from "./types";

/**
 * Profile Annotation でない (旧形式の Certificate など) 場合はエラー
 *
 * バリデーターを指定しない場合もスキーマに依らず旧形式の Certificate を拒否する
 */
function validateProfileAnnotationType<T extends Certificate>(
  verifiedVc: VerifiedJwtVc<T>,
): VerifiedJwtVc<T> | CertificateNotSupported<T> {
  const type: unknown = verifiedVc.doc.type;
  if (Array.isArray(type) && type.includes("ProfileAnnotation")) {
    return verifiedVc;
  }
  return new CertificateNotSupported(
    "Certificate is not supported. Use Profile Annotation instead.",
    verifiedVc,
  );
}

function validateCertificateExpiry<T extends Certificate>(
  verifiedVc: VerifiedJwtVc<T>,
): VerifiedJwtVc<T> | CertificateExpired<T> {
  const now = new Date();
  const validFrom = verifiedVc.doc.validFrom
    ? new Date(verifiedVc.doc.validFrom)
    : null;
  const validUntil = verifiedVc.doc.validUntil
    ? new Date(verifiedVc.doc.validUntil)
    : null;

  if (validFrom && now < validFrom) {
    return new CertificateExpired("Certificate not yet valid", verifiedVc);
  }
  if (validUntil && now > validUntil) {
    return new CertificateExpired("Certificate expired", verifiedVc);
  }

  return verifiedVc;
}

/** annotations プロパティの署名検証 */
export async function verifyAnnotations(
  paIssuerKeys: MappedKeys,
  annotations?: UnverifiedJwtVc<Certificate>[],
  options: {
    /** バリデーター */
    validator?: VcValidatorFactory;
    /** ロガー (デフォルト: `console`) */
    logger?: Logger;
    /** 対象の Originator Profile の位置を指す JSONPath */
    at?: string;
  } = {},
) {
  const { validator, logger = console, at } = options;
  if (!annotations) return;
  return await Promise.all(
    annotations.map(async (annotation, index) => {
      const verify = OpVerifier<Certificate>(
        paIssuerKeys,
        annotation,
        validator?.(
          // TODO: Profile Annotation とその派生のスキーマとして整理
          z.union([
            JapaneseExistencePA,
            IssuerAccreditation,
            ProfileAnnotationIssuerRegistration,
            ProfileAnnotation,
          ]),
        ),
      );

      const result = await verify(annotation.source);
      if (result instanceof Error) {
        return result;
      }

      const pa = validateProfileAnnotationType(result);
      if (pa instanceof CertificateNotSupported) {
        return pa;
      }

      const valid = validateCertificateExpiry(pa);
      if (valid instanceof CertificateExpired) {
        return valid;
      }

      await verifyImageDigestSri(valid.doc.credentialSubject.image, {
        logger,
        ...(at && { at: childPointer(at, "annotations", index) }),
      });

      return valid;
    }),
  );
}

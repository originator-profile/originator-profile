import { Keys } from "@originator-profile/cryptography";
import { Jwk, OpVc } from "@originator-profile/model";
import { exportJWK, jwtVerify, type JWTPayload } from "jose";
import { JOSEError, JWTClaimValidationFailed } from "jose/errors";
import { VcValidateFailed, VcVerifyFailed } from "../errors";
import { VcValidator } from "../validate-vc";
import { toVerifiedJwtVc } from "./map-vc";
import {
  JwtVcVerificationFailure,
  JwtVcVerificationResult,
  VerifiedJwtVc,
} from "./types";

/**
 * iss クレームと VC の issuer プロパティが一致するか確かめる
 *
 * NOTE: 検証鍵の発行者は iss で確かめるが、復号した VC は iss を含まず、以後は
 * issuer を発行者として扱う
 * @throws {JWTClaimValidationFailed} 一致しない
 */
function assertIssuerMatches(payload: JWTPayload & { issuer: string }) {
  if (payload.iss === payload.issuer) return;
  throw new JWTClaimValidationFailed(
    '"iss" claim does not match the "issuer" property',
    payload,
    "iss",
    "check_failed",
  );
}

/**
 * JWT VC の検証者の作成
 * @param keys 公開鍵
 * @param issuer 公開鍵の有効な発行者
 * @param validator バリデーター
 * @return 検証者
 */
export function JwtVcVerifier<T extends OpVc>(
  keys: Keys,
  issuer: string | string[],
  validator?: VcValidator<VerifiedJwtVc<T>>,
) {
  /**
   * JWT VC の検証
   * @param jwt JWT
   * @return 検証結果
   */
  async function verify(jwt: string): Promise<JwtVcVerificationResult<T>> {
    const verified = await jwtVerify<T>(jwt, keys, { issuer })
      .then((result) => {
        assertIssuerMatches(result.payload);
        return result;
      })
      .catch((e: JOSEError) => e);
    if (verified instanceof JOSEError) {
      return new VcVerifyFailed<JwtVcVerificationFailure>(
        "JWT VC Verification Failure",
        {
          source: jwt,
          error: verified,
        },
      );
    }
    const { payload, protectedHeader, key } = verified;
    const jwk = (await exportJWK(key)) as Jwk;
    const vc = toVerifiedJwtVc<T>(payload, protectedHeader, jwt, jwk);
    if (!validator) return vc;
    const validated = validator(vc);
    if (validated instanceof VcValidateFailed) return validated;
    validated.validated = true;
    return validated;
  }

  return verify;
}

export type JwtVcVerifier<T extends OpVc> = ReturnType<typeof JwtVcVerifier<T>>;

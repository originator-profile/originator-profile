import { generateKey, LocalKeys } from "@originator-profile/cryptography";
import { OpVc } from "@originator-profile/model";
import { addYears, subDays, subYears } from "date-fns";
import { importJWK, SignJWT } from "jose";
import { describe, expect, test } from "vitest";
import { VcVerifyFailed } from "../errors";
import { signJwtVc } from "./sign-vc";
import { JwtVcVerifier } from "./verify-vc";

const issuedAt = new Date();
const expiredAt = addYears(new Date(), 10);
const vc = {
  type: ["VerifiableCredential"],
  "@context": [
    "https://www.w3.org/ns/credentials/v2",
    "https://originator-profile.org/ns/credentials/v1",
  ],
  issuer: "dns:example.com",
  credentialSubject: {
    id: "dns:example.com",
    type: "CredentialSubject",
  },
} as const satisfies OpVc;

describe("JWT VC の検証", () => {
  test("検証に成功", async () => {
    const { publicKey, privateKey } = await generateKey();
    const keys = LocalKeys({ keys: [publicKey] });
    const verifier = JwtVcVerifier(keys, "dns:example.com");
    const jwt = await signJwtVc(vc, privateKey, { issuedAt, expiredAt });
    const result = await verifier(jwt);
    expect(result).not.toBeInstanceOf(Error);
    // @ts-expect-error assert
    expect(result.doc).toStrictEqual(vc);
  });

  test("VC の issuer が検証者にとって未知ならば検証に失敗", async () => {
    const evilProfile = {
      ...vc,
      issuer: "dns:evil.example.org",
    } as const satisfies OpVc;
    const { publicKey, privateKey } = await generateKey();
    const keys = LocalKeys({ keys: [publicKey] });
    const verifier = JwtVcVerifier(keys, "dns:example.org");
    const jwt = await signJwtVc(evilProfile, privateKey, {
      issuedAt,
      expiredAt,
    });
    const result = await verifier(jwt);
    expect(result).toBeInstanceOf(VcVerifyFailed);
  });

  test("iss クレームと VC の issuer が異なれば検証に失敗", async () => {
    const { publicKey, privateKey } = await generateKey();
    const keys = LocalKeys({ keys: [publicKey] });
    const verifier = JwtVcVerifier(keys, [
      "dns:example.com",
      "dns:example.org",
    ]);
    const signWithIss = async (iss: string) =>
      new SignJWT(vc)
        .setProtectedHeader({ alg: "ES256", kid: publicKey.kid })
        .setIssuer(iss)
        .setExpirationTime(expiredAt)
        .sign(await importJWK(privateKey, "ES256"));

    expect(
      await verifier(await signWithIss("dns:example.com")),
    ).not.toBeInstanceOf(Error);
    const result = await verifier(await signWithIss("dns:example.org"));
    expect(result).toBeInstanceOf(VcVerifyFailed);
    // @ts-expect-error assert
    expect(result.result.error.code).toBe("ERR_JWT_CLAIM_VALIDATION_FAILED");
  });

  test("VC の有効期限が過ぎていれば検証に失敗", async () => {
    const expiredAt = subDays(new Date(), 1);
    const issuedAt = subYears(expiredAt, 1);
    const { publicKey, privateKey } = await generateKey();
    const keys = LocalKeys({ keys: [publicKey] });
    const verifier = JwtVcVerifier(keys, "dns:example.org");
    const jwt = await signJwtVc(vc, privateKey, { issuedAt, expiredAt });
    const result = await verifier(jwt);
    expect(result).toBeInstanceOf(VcVerifyFailed);
  });
});

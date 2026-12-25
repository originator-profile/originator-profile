import { generateKey } from "@originator-profile/cryptography";
import { CoreProfile, Jwk, OpVc } from "@originator-profile/model";
import {
  JwtVcVerifier,
  signJwtVc,
} from "@originator-profile/securing-mechanism";
import { signCp } from "@originator-profile/sign";
import { describe, expect, test } from "vitest";
import { cp, patch, wmp } from "../helper";
import { DecodedOps } from "../originator-profile-set";
import { signOptions } from "../originator-profile-set/helper";
import { getMappedKeys, getTupledKeys } from "./get-keys";

const opId = {
  some: "dns:some.example.org" as const,
  another: "dns:another.example.org" as const,
};

describe("get-keys", async () => {
  const some = await generateKey();
  const another = await generateKey();
  const someCp: CoreProfile = patch(cp, [
    {
      op: "replace",
      path: ["credentialSubject", "id"],
      value: opId.some,
    },
    {
      op: "add",
      path: ["credentialSubject", "jwks", "keys", 0],
      value: some.publicKey,
    },
  ]);
  const anotherCp: CoreProfile = patch(cp, [
    {
      op: "replace",
      path: ["credentialSubject", "id"],
      value: opId.another,
    },
    {
      op: "add",
      path: ["credentialSubject", "jwks", "keys", 0],
      value: another.publicKey,
    },
  ]);
  const ops: DecodedOps = [
    {
      core: {
        doc: someCp,
        source: "",
      },
      media: [{ doc: wmp, source: "" }],
    },
    {
      core: {
        doc: anotherCp,
        source: "",
      },
      media: [{ doc: wmp, source: "" }],
    },
  ];

  test("getMappedKeys()はOP IDと鍵の連想配列が得られる", () => {
    const result = getMappedKeys(ops);

    // 2つのOP IDが存在すること
    expect(Object.keys(result)).toHaveLength(2);
    expect(result[opId.some]).toBeDefined();
    expect(result[opId.another]).toBeDefined();

    // 各OP IDに対応する鍵が正しく取得されていること
    expect(result[opId.some].keys).toHaveLength(1);
    expect(result[opId.some].keys[0]).toEqual(some.publicKey);

    expect(result[opId.another].keys).toHaveLength(1);
    expect(result[opId.another].keys[0]).toEqual(another.publicKey);
  });

  test("getTupledKeys()はOP IDと鍵のタプルが得られる", async () => {
    const [opIds, keys] = getTupledKeys(ops);
    const vc: OpVc = {
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://originator-profile.org/ns/credentials/v1",
      ],
      type: ["VerifiableCredential"],
      issuer: opId.some,
      credentialSubject: { id: "urn:example:some-vc" },
    };
    const issuedAt = new Date();
    const expiredAt = new Date(issuedAt);
    expiredAt.setFullYear(expiredAt.getFullYear() + 1);

    // OP IDが配列で返されること
    expect(Array.isArray(opIds)).toBe(true);
    expect(opIds).toHaveLength(2);
    expect(opIds).toContain(opId.some);
    expect(opIds).toContain(opId.another);

    // Keys が検証用関数として機能することを確認
    expect(typeof keys).toBe("function");

    // 実際にJWTを作成して検証できることを確認
    const jwt = await signJwtVc(vc, some.privateKey, {
      issuedAt,
      expiredAt,
    });
    const verify = JwtVcVerifier(keys, opId.some);
    const result = await verify(jwt);
    expect(result).not.toBeInstanceOf(Error);
    // @ts-expect-error assert
    expect(result.doc).toStrictEqual(vc);
  });

  test.each([
    { issuer: opId.some, signer: some, valid: true },
    { issuer: opId.another, signer: another, valid: true },
    { issuer: opId.some, signer: another, valid: false },
    { issuer: opId.another, signer: some, valid: false },
    { issuer: "dns:unknown.example.org", signer: some, valid: false },
  ])(
    "getTupledKeys()の鍵は、その鍵を持つ発行者のVCだけを検証できる ($issuer, $valid)",
    async ({ issuer, signer, valid }) => {
      const [opIds, keys] = getTupledKeys(ops);
      const verify = JwtVcVerifier<CoreProfile>(keys, opIds);
      const result = await verify(
        await signCp({ ...cp, issuer }, signer.privateKey, signOptions),
      );
      expect(!(result instanceof Error)).toBe(valid);
    },
  );

  test.each([
    { issuer: opId.some, signer: some },
    { issuer: opId.another, signer: another },
  ])(
    "getTupledKeys()は発行者の間でkidが重複しても、それぞれの鍵で検証できる ($issuer)",
    async ({ issuer, signer }) => {
      const kid = "shared-kid";
      const withKid = (doc: CoreProfile, publicKey: Jwk): CoreProfile =>
        patch(doc, [
          {
            op: "replace",
            path: ["credentialSubject", "jwks", "keys", 0],
            value: { ...publicKey, kid },
          },
        ]);
      const [opIds, keys] = getTupledKeys([
        { core: { doc: withKid(someCp, some.publicKey), source: "" } },
        { core: { doc: withKid(anotherCp, another.publicKey), source: "" } },
      ]);
      const verify = JwtVcVerifier<CoreProfile>(keys, opIds);
      const result = await verify(
        await signCp({ ...cp, issuer }, signer.privateKey, {
          ...signOptions,
          kid,
        }),
      );
      expect(result).not.toBeInstanceOf(Error);
    },
  );

  test("getMappedKeys()は同じOP IDの鍵を重複排除する", async () => {
    const additionalKey1 = await generateKey();
    const additionalKey2 = await generateKey();

    // 同じOP IDで異なる鍵を持つCPを作成
    const cpWithMultipleKeys: CoreProfile = patch(someCp, [
      {
        op: "add",
        path: ["credentialSubject", "jwks", "keys", 1],
        value: additionalKey1.publicKey,
      },
      {
        op: "add",
        path: ["credentialSubject", "jwks", "keys", 2],
        value: additionalKey2.publicKey,
      },
    ]);

    const opsWithMultipleKeys: DecodedOps = patch(ops, [
      {
        op: "add",
        path: [2],
        value: {
          core: { doc: cpWithMultipleKeys, source: "" },
          media: [{ doc: wmp, source: "" }],
        },
      },
    ]);

    const result = getMappedKeys(opsWithMultipleKeys);

    // 同じOP IDでも鍵が重複排除されていること
    expect(result[opId.some].keys).toHaveLength(3);
    expect(result[opId.some].keys).toContainEqual(some.publicKey);
    expect(result[opId.some].keys).toContainEqual(additionalKey1.publicKey);
    expect(result[opId.some].keys).toContainEqual(additionalKey2.publicKey);
  });

  test("getMappedKeys()は空のOPSに対して空のオブジェクトを返す", () => {
    const result = getMappedKeys([]);
    expect(Object.keys(result)).toHaveLength(0);
  });

  test("getTupledKeys()は空のOPSに対して空の配列とKeysを返す", () => {
    const [opIds, keys] = getTupledKeys([]);
    expect(opIds).toHaveLength(0);
    // Keys が検証用関数として返されること
    expect(typeof keys).toBe("function");
  });
});

import { generateKey } from "@originator-profile/cryptography";
import type {
  Jwk,
  OriginatorProfileSet,
  WebsiteProfile,
} from "@originator-profile/model";
import { signJwtVc } from "@originator-profile/securing-mechanism";
import { signCp } from "@originator-profile/sign";
import { subYears } from "date-fns";
import { assert, describe, expect, test } from "vitest";
import { certificate, cp, opId, patch, wmp, wsp } from "../helper";
import { buildOpsFixture, signOptions } from "../originator-profile-set/helper";
import { prepareRegistry, verifyRegistry } from "../registry";
import { problemType } from "../result/problem-types";
import { SiteProfileInvalid, SiteProfileVerifyFailed } from "../site-profile";
import { verifyWebsite } from "./verify-website";

/** 検証中の通知を握りつぶす */
const silent = { warn: () => {}, info: () => {} };

describe("verifyWebsite", () => {
  test("レジストリの発信者を検証鍵に加えて Site Profile の発信者を検証する", async () => {
    const { authorityOp, certifierOp, originatorOp } = await buildOpsFixture();
    // Profile Annotation 発行者の Core Profile をレジストリ側だけが持つ状態にする
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;

    const result = await verifyWebsite("https://originator.example.org", {
      siteProfile: { originators: [originatorOp], sites: [] },
      registry,
      logger: silent,
    });

    // originators の検証は通り、Website Profile がないことだけが失敗の理由になる
    assert(!result.status, "検証は失敗するはず");
    expect(result.errors[0]).toEqual({
      type: problemType(SiteProfileInvalid.code),
      title: "No Website Profile found",
    });
    // Site Profile の発信者だけを含み、レジストリの発信者は含まない
    expect(
      result.outcome?.originators.map(({ core }) => core?.credentialSubject.id),
    ).toEqual([opId.originator]);
  });

  test("検証時刻・時刻の境界・検証範囲・入力の範囲を結果に載せる", async () => {
    const { authorityOp, certifierOp, originatorOp } = await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;

    const result = await verifyWebsite("https://originator.example.org", {
      siteProfile: { originators: [originatorOp], sites: [] },
      registry,
      logger: silent,
    });

    expect(Date.parse(result.verifiedAt)).not.toBeNaN();
    expect(result.validUntil).toBe(signOptions.expiredAt.toISOString());
    // image データ型の検証の失敗は、移行期間中は結果の状態に反映しない
    expect(result.scope).toEqual(["sp-vc", "allowed-origin"]);
    expect(result.inputRange).toEqual([
      { kind: "registry" },
      { kind: "site-profile" },
    ]);
  });

  test("レジストリに発行者の Core Profile がない場合は検証に失敗する", async () => {
    const { authorityOp, originatorOp } = await buildOpsFixture();
    const registry = prepareRegistry([authorityOp]);
    if (registry instanceof Error) throw registry;

    const result = await verifyWebsite("https://originator.example.org", {
      siteProfile: { originators: [originatorOp], sites: [] },
      registry,
      logger: silent,
    });

    assert(!result.status, "検証は失敗するはず");
    expect(result.errors[0]?.type).toBe(
      problemType(SiteProfileVerifyFailed.code),
    );
    // 失敗した Profile Annotation の位置が JSONPath で示される
    expect(result.errors.map(({ pointer }) => pointer)).toContain(
      "$.originators[0].annotations[0]",
    );
  });

  test("別の Core Profile 発行者の鍵で署名した Core Profile は検証に失敗する", async () => {
    const { authorityOp, certifierOp } = await buildOpsFixture();
    const another = await generateKey();
    const anotherId = "dns:another-cp-issuer.example.org";
    const anotherOp = {
      core: await signCp(
        {
          ...cp,
          issuer: anotherId,
          credentialSubject: {
            ...cp.credentialSubject,
            id: anotherId,
            jwks: { keys: [another.publicKey] },
          },
        },
        another.privateKey,
        signOptions,
      ),
    };
    const registry = prepareRegistry([authorityOp, certifierOp, anotherOp]);
    if (registry instanceof Error) throw registry;
    const originator = await generateKey();
    const originatorCp = {
      ...cp,
      credentialSubject: {
        ...cp.credentialSubject,
        jwks: { keys: [originator.publicKey] },
      },
    };
    const sites = [await signJwtVc(wsp, originator.privateKey, signOptions)];
    const verify = async (issuer: string, signer: Jwk, language?: string) => {
      const core = await signCp(
        { ...originatorCp, issuer },
        signer,
        signOptions,
      );
      const { status } = await verifyWebsite("https://originator.example.org", {
        siteProfile: { originators: [{ core }], sites },
        registry,
        logger: silent,
        ...(language && { presentation: { language } }),
      });
      return status;
    };

    const { privateKey } = another;
    expect(await verify(anotherId, privateKey)).toBe(true);
    expect(await verify(anotherId, privateKey, "ja")).toBe(true);
    // authority を名乗り、another の鍵で署名する
    expect(await verify(opId.authority, privateKey)).toBe(false);
    expect(await verify(opId.authority, privateKey, "ja")).toBe(false);
  });

  test("渡したレジストリの検証結果が失敗していれば検証に失敗する", async () => {
    const { authorityOp, certifierOp, originatorOp } = await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;
    const failed = prepareRegistry([authorityOp, originatorOp]);
    if (failed instanceof Error) throw failed;
    // Profile Annotation 発行者の Core Profile がなく、レジストリの検証に失敗する
    const verifiedRegistry = await verifyRegistry(failed, { logger: silent });
    assert(!verifiedRegistry.status, "レジストリの検証は失敗するはず");

    const result = await verifyWebsite("https://originator.example.org", {
      siteProfile: { originators: [], sites: [] },
      registry,
      verifiedRegistry,
      logger: silent,
    });

    assert(!result.status, "検証は失敗するはず");
    expect(result.errors).toEqual(
      verifiedRegistry.errors.filter(({ pointer }) => !pointer),
    );
  });

  test("securing mechanism の情報を位置とともに収集する", async () => {
    const { authorityOp, certifierOp, originatorOp } = await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;

    const result = await verifyWebsite("https://originator.example.org", {
      siteProfile: { originators: [originatorOp], sites: [] },
      registry,
      logger: silent,
    });

    const core = result.securingResults.find(
      ({ pointer }) => pointer === "$.originators[0].core",
    );
    expect(core).toMatchObject({ status: true, algorithm: "ES256" });
    expect(core?.source).toBeTypeOf("string");
    expect(core?.verificationKey).toBeDefined();
  });

  test("デコード失敗と混在した WSP も署名検証されてから結果に含まれる", async () => {
    const { authority, authorityOp, certifierOp, originatorOp } =
      await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;
    // 発行者の Core Profile にない鍵で署名した、デコードはできる WSP
    const invalidSignatureWsp = await signJwtVc(
      wsp,
      authority.privateKey,
      signOptions,
    );

    const result = await verifyWebsite("https://originator.example.org", {
      siteProfile: {
        originators: [originatorOp],
        sites: [invalidSignatureWsp, "invalid-jwt"],
      },
      registry,
      logger: silent,
    });

    assert(!result.status, "検証は失敗するはず");
    expect(result.errors[0]?.type).toBe(problemType(SiteProfileInvalid.code));
    // 署名検証に失敗した WSP のペイロードは outcome に含まれない
    expect(result.outcome?.sites).toEqual([null, null]);
    // 署名検証を通過していない WSP は成功として記録されない
    const sites = result.securingResults.filter(({ pointer }) =>
      pointer.startsWith("$.sites"),
    );
    expect(sites).toMatchObject([
      { pointer: "$.sites[0]", status: false },
      { pointer: "$.sites[1]", status: false },
    ]);
  });
});

describe("verifyWebsite (提示対象による絞り込み)", async () => {
  const { authority, certifier, authorityOp, certifierOp } =
    await buildOpsFixture();
  const registry = prepareRegistry([authorityOp, certifierOp]);
  if (registry instanceof Error) throw registry;
  const origin = "https://originator.example.org";
  const originator = await generateKey();
  const originatorOp = {
    core: await signCp(
      patch(cp, [
        {
          op: "add",
          path: ["credentialSubject", "jwks", "keys", 0],
          value: originator.publicKey,
        },
      ]),
      authority.privateKey,
      signOptions,
    ),
    annotations: [
      await signJwtVc(certificate, certifier.privateKey, signOptions),
    ],
    media: [await signJwtVc(wmp, authority.privateKey, signOptions)],
  };
  /** 提示と関係のない、Core Profile の期限が切れた発信者 */
  const staleOp = {
    core: await signCp(
      patch(cp, [
        {
          op: "replace",
          path: ["credentialSubject", "id"],
          value: opId.invalid,
        },
      ]),
      authority.privateKey,
      {
        issuedAt: subYears(signOptions.issuedAt, 2),
        expiredAt: subYears(signOptions.issuedAt, 1),
      },
    ),
  };
  const wspEn: WebsiteProfile = patch(wsp, [
    { op: "replace", path: ["@context", 3, "@language"], value: "en" },
    { op: "replace", path: ["credentialSubject", "name"], value: "English" },
  ]);
  const signWsp = (profile: WebsiteProfile) =>
    signJwtVc(profile, originator.privateKey, signOptions);
  const sites = [await signWsp(wsp), await signWsp(wspEn)];

  test("提示する WSP とその発行者だけを検証し、範囲外の発信者は検証しない", async () => {
    const siteProfile = { originators: [staleOp, originatorOp], sites };

    const full = await verifyWebsite(origin, {
      siteProfile,
      registry,
      logger: silent,
    });
    // 全件を検証すると、期限の切れた Core Profile で失敗する
    assert(!full.status, "全件の検証は失敗するはず");
    expect(full.errors.map(({ pointer }) => pointer)).toContain(
      "$.originators[0].core",
    );

    const result = await verifyWebsite(origin, {
      siteProfile,
      registry,
      logger: silent,
      presentation: { language: "en-US" },
    });

    assert(result.status, "検証は成功するはず");
    expect(
      result.outcome.sites.map((site) => site?.credentialSubject.name),
    ).toEqual([undefined, "English"]);
    expect(result.outcome.originators[0]).toEqual({ core: null });
    expect(result.outcome.originators[1]?.core?.credentialSubject.id).toBe(
      opId.originator,
    );
    expect(result.range).toEqual({
      basis: "presentation",
      opIds: [opId.originator],
      pointers: ["$.originators[1]", "$.sites[1]"],
      language: "en-US",
    });
    expect(
      result.securingResults.filter(({ pointer }) =>
        pointer.startsWith("$.originators[0]"),
      ),
    ).toEqual([]);
  });

  test("選ばなかった WSP の allowedOrigin は検証しない", async () => {
    const otherOrigin: WebsiteProfile = patch(wsp, [
      {
        op: "replace",
        path: ["credentialSubject", "allowedOrigin"],
        value: ["https://other.example.org"],
      },
    ]);
    const siteProfile = {
      originators: [originatorOp],
      sites: [await signWsp(otherOrigin), sites[1]],
    };

    const en = await verifyWebsite(origin, {
      siteProfile,
      registry,
      logger: silent,
      presentation: { language: "en" },
    });
    expect(en.status).toBe(true);

    const ja = await verifyWebsite(origin, {
      siteProfile,
      registry,
      logger: silent,
      presentation: { language: "ja" },
    });
    assert(!ja.status, "検証は失敗するはず");
    expect(ja.errors[0]).toEqual({
      type: problemType(SiteProfileVerifyFailed.code),
      title: "Website Profile verify failed",
    });
  });

  test("範囲内の発信者の検証に失敗すれば検証に失敗する", async () => {
    // Profile Annotation 発行者の Core Profile がない
    const withoutCertifier = prepareRegistry([authorityOp]);
    if (withoutCertifier instanceof Error) throw withoutCertifier;

    const result = await verifyWebsite(origin, {
      siteProfile: { originators: [staleOp, originatorOp], sites },
      registry: withoutCertifier,
      logger: silent,
      presentation: { language: "ja" },
    });

    assert(!result.status, "検証は失敗するはず");
    expect(result.errors[0]?.type).toBe(
      problemType(SiteProfileVerifyFailed.code),
    );
    expect(result.errors.map(({ pointer }) => pointer)).toContain(
      "$.originators[1].annotations[0]",
    );
  });

  test("範囲外の発信者も復号できなければ検証に失敗する", async () => {
    const originators: OriginatorProfileSet = [
      { core: "invalid-jwt" },
      originatorOp,
    ];

    const result = await verifyWebsite(origin, {
      siteProfile: { originators, sites },
      registry,
      logger: silent,
      presentation: { language: "ja" },
    });

    assert(!result.status, "検証は失敗するはず");
    expect(result.errors[0]?.type).toBe(problemType(SiteProfileInvalid.code));
  });
});

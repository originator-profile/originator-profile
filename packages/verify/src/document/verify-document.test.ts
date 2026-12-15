import { generateKey } from "@originator-profile/cryptography";
import type { OriginatorProfileSet } from "@originator-profile/model";
import { signJwtVc } from "@originator-profile/securing-mechanism";
import { signCa, signCp } from "@originator-profile/sign";
import { subYears } from "date-fns";
import { assert, describe, expect, test } from "vitest";
import { CasVerifyFailed } from "../content-attestation-set";
import { article, pa, cp, opId, patch, wmp } from "../helper";
import type { VerifyIntegrity } from "../integrity";
import {
  CoreProfileNotFound,
  OpsVerifier,
  OpsVerifyFailed,
} from "../originator-profile-set";
import { buildOpsFixture, signOptions } from "../originator-profile-set/helper";
import { prepareRegistry, verifyRegistry, type Registry } from "../registry";
import {
  convertOps,
  createCollector,
  type OriginatorPayload,
} from "../result/convert";
import { ProblemType, problemType } from "../result/problem-types";
import { toProblemDetails } from "../result/to-problem-details";
import { unresolvedIssuersOf } from "./unresolved-issuers";
import {
  verifyDocument,
  type SharedOriginators,
  type VerificationTarget,
} from "./verify-document";

/** 検証中の通知を握りつぶす */
const silent = { warn: () => {}, info: () => {} };

/** CAS が空の文書、または発行者の Core Profile がない CA では呼ばれない */
const notCalled: VerifyIntegrity = () => {
  throw new Error("verifyIntegrity should not be called");
};

const subjectIds = (ops: OriginatorPayload[]) =>
  ops.flatMap((op) => op.core?.credentialSubject.id ?? []);

/** レジストリを検証して共有の発信者にする */
const sharedRegistry = async (
  registry: Registry,
): Promise<SharedOriginators> => ({
  registry: await verifyRegistry(registry, { logger: silent }),
});

/**
 * レジストリと Web サイトの発信者を検証して共有の発信者にする
 *
 * Web サイトの検証結果のうち、発信者の部分だけを模す。
 */
const sharedSite = async (
  registry: Registry,
  originators: OriginatorProfileSet,
): Promise<Required<SharedOriginators>> => {
  const verifiedRegistry = await verifyRegistry(registry, { logger: silent });
  const verified = await OpsVerifier(
    originators,
    registry.keys,
    registry.issuer,
    { logger: silent, trusted: verifiedRegistry.outcome?.originators },
  )();
  const collect = createCollector();
  const outcome = { originators: convertOps(verified, collect) };
  return {
    registry: verifiedRegistry,
    site:
      verified instanceof Error
        ? {
            status: false,
            outcome,
            securingResults: collect.securingResults,
            warnings: [],
            info: [],
            errors: [toProblemDetails(verified), ...collect.errors],
          }
        : {
            status: true,
            outcome,
            securingResults: collect.securingResults,
            warnings: [],
            info: [],
          },
  };
};

const target = (
  overrides: Partial<VerificationTarget> = {},
): VerificationTarget => ({
  ops: [],
  cas: [],
  url: "https://www.example.org/a",
  frameType: "outermost_frame",
  verifyIntegrity: notCalled,
  ...overrides,
});

describe("verifyDocument", () => {
  test("文書の OPS を、共有の発信者を検証鍵に加えて検証する", async () => {
    const { authorityOp, certifierOp, originatorOp } = await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;
    const input = target({ ops: [originatorOp], frameType: "sub_frame" });

    const result = await verifyDocument(input, {
      registry,
      shared: await sharedRegistry(registry),
      logger: silent,
    });

    expect(result.status).toBe(true);
    expect(result.outcome?.target).toBe(input);
    // 共有の発信者は結果に含めず、文書の発信者だけが並ぶ
    expect(subjectIds(result.outcome?.originators ?? [])).toEqual([
      opId.originator,
    ]);
  });

  test("他の文書に設置された OPS は CA の検証に用いない", async () => {
    const { authorityOp, certifierOp } = await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;
    // 発行者の Core Profile は兄弟の文書にしかない
    const { privateKey } = await generateKey();
    const ca = await signCa(article, privateKey, signOptions);

    const result = await verifyDocument(
      target({
        cas: [ca],
        url: "https://www.example.org/articles/example",
        frameType: "sub_frame",
      }),
      { registry, shared: await sharedRegistry(registry), logger: silent },
    );

    assert(!result.status, "検証は失敗するはず");
    expect(result.errors[0]).toMatchObject({
      type: problemType(CasVerifyFailed.code),
      pointer: "$.cas",
    });
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        type: problemType(CoreProfileNotFound.code),
        pointer: "$.cas[0].attestation",
      }),
    );
  });

  test("Web サイトの発信者はトップレベル文書の検証鍵に加わる", async () => {
    const { authorityOp, certifierOp, originatorOp } = await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;

    // 発行者の Core Profile は Web サイトの発信者にだけある
    const { privateKey } = await generateKey();
    const ca = await signCa(article, privateKey, signOptions);

    const result = await verifyDocument(
      target({ cas: [ca], url: "https://www.example.org/articles/example" }),
      {
        registry,
        shared: await sharedSite(registry, [originatorOp]),
        logger: silent,
      },
    );

    // 発行者の Core Profile は見つかり、署名の検証まで進む
    expect(result.errors ?? []).not.toContainEqual(
      expect.objectContaining({ type: problemType(CoreProfileNotFound.code) }),
    );
    expect(result.inputRange).toContainEqual({ kind: "site-profile" });
  });

  test("Web サイトの発信者をサブフレームの検証に用いない", async () => {
    const { authorityOp, certifierOp, originatorOp } = await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;
    const shared = await sharedSite(registry, [originatorOp]);

    await expect(
      verifyDocument(target({ frameType: "sub_frame" }), {
        registry,
        shared,
        logger: silent,
      }),
    ).rejects.toThrow(TypeError);
  });

  test("共有の発信者の検証に失敗していれば文書の検証も失敗する", async () => {
    const { authorityOp, originatorOp } = await buildOpsFixture();
    // Profile Annotation 発行者の Core Profile がどこにもない
    const registry = prepareRegistry([authorityOp]);
    if (registry instanceof Error) throw registry;
    const shared = await sharedSite(registry, [originatorOp]);

    const result = await verifyDocument(target(), {
      registry,
      shared,
      logger: silent,
    });

    assert(!result.status, "検証は失敗するはず");
    // 共有の発信者の中を指す問題は含めず、失敗の要約だけを載せる
    expect(result.errors).toEqual(
      shared.site.errors?.filter(({ pointer }) => !pointer),
    );
    expect(result.errors).not.toHaveLength(0);
    expect(result.outcome?.originators).toEqual([]);
  });

  test("文書の OPS の検証に失敗した場合はその理由を返す", async () => {
    const { authorityOp, originatorOp } = await buildOpsFixture();
    // Profile Annotation 発行者の Core Profile がどこにもない
    const registry = prepareRegistry([authorityOp]);
    if (registry instanceof Error) throw registry;

    const result = await verifyDocument(target({ ops: [originatorOp] }), {
      registry,
      shared: await sharedRegistry(registry),
      logger: silent,
    });

    assert(!result.status, "検証は失敗するはず");
    expect(result.errors[0]?.type).toBe(problemType(OpsVerifyFailed.code));
    // 文書の発信者の位置を指す
    expect(result.errors).toContainEqual(
      expect.objectContaining({ pointer: "$.originators[0]" }),
    );
  });

  test("CAS の検証に失敗した場合はその位置を示す", async () => {
    const { authorityOp, certifierOp, originatorOp } = await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;

    const result = await verifyDocument(
      target({ ops: [originatorOp], cas: ["not-a-jwt"] }),
      { registry, shared: await sharedRegistry(registry), logger: silent },
    );

    assert(!result.status, "検証は失敗するはず");
    expect(result.errors[0]).toMatchObject({
      type: problemType(CasVerifyFailed.code),
      pointer: "$.cas",
    });
    // 復号できなかった CA は null で位置が保たれる
    expect(result.outcome?.cas).toEqual([{ main: false, attestation: null }]);
  });

  test("検証時刻・時刻の境界・検証範囲を結果に載せる", async () => {
    const { authorityOp, certifierOp, originatorOp } = await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;

    const result = await verifyDocument(
      target({ ops: [originatorOp], frameType: "sub_frame" }),
      { registry, shared: await sharedRegistry(registry), logger: silent },
    );

    expect(Date.parse(result.verifiedAt)).not.toBeNaN();
    expect(result.validUntil).toBe(signOptions.expiredAt.toISOString());
    // image データ型の検証の失敗は、移行期間中は結果の状態に反映しない
    expect(result.scope).not.toContain("image");
    expect(result.inputRange).toEqual([
      { kind: "registry" },
      { kind: "document", url: "https://www.example.org/a" },
    ]);
  });

  test("時刻の境界は、用いた VC の有効期間の終了のうち最も早いもの", async () => {
    const { authorityOp, certifierOp, originatorOp, certifier } =
      await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;
    // PA の有効期間の終了が、どの VC の有効期限よりも早い
    const validUntil = new Date(
      signOptions.expiredAt.getTime() - 24 * 60 * 60 * 1000,
    ).toISOString();
    const op = {
      ...originatorOp,
      annotations: [
        await signJwtVc(
          { ...pa, validUntil },
          certifier.privateKey,
          signOptions,
        ),
      ],
    };

    const result = await verifyDocument(
      target({ ops: [op], frameType: "sub_frame" }),
      { registry, shared: await sharedRegistry(registry), logger: silent },
    );

    expect(result.status).toBe(true);
    expect(result.validUntil).toBe(validUntil);
  });

  test("文書の検証中の通知を、文書の発信者の位置で結果に載せる", async () => {
    const { authorityOp, certifierOp, originatorOp } = await buildOpsFixture();
    const registry = prepareRegistry([authorityOp, certifierOp]);
    if (registry instanceof Error) throw registry;

    const result = await verifyDocument(target({ ops: [originatorOp] }), {
      registry,
      shared: await sharedRegistry(registry),
      logger: silent,
    });

    // 認定されていない Profile Annotation Issuer の通知が、位置とともに info に載る
    expect(result.info).toContainEqual(
      expect.objectContaining({
        type: ProblemType.PaIssuerNotAccredited,
        pointer: expect.stringMatching(
          /^\$\.originators\[0\]\.annotations\[\d+\]$/,
        ),
      }),
    );
  });
});

describe("verifyDocument (提示対象による絞り込み)", async () => {
  const { authority, certifier, authorityOp, certifierOp } =
    await buildOpsFixture();
  const registry = prepareRegistry([authorityOp, certifierOp]);
  if (registry instanceof Error) throw registry;
  const originator = await generateKey();
  const originatorCp = patch(cp, [
    {
      op: "add",
      path: ["credentialSubject", "jwks", "keys", 0],
      value: originator.publicKey,
    },
  ]);
  const originatorOp = {
    core: await signCp(originatorCp, authority.privateKey, signOptions),
    annotations: [
      await signJwtVc(pa, certifier.privateKey, signOptions),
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
  const textTarget = {
    op: "add" as const,
    path: ["target", 0],
    value: {
      type: "TextTargetIntegrity",
      content: "<!doctype html><html><body>ok</body></html>",
      cssSelector: "body",
    },
  };
  const ca = await signCa(
    patch(article, [textTarget]),
    originator.privateKey,
    signOptions,
  );
  /** レジストリの鍵ではなく、自分の鍵で署名した Core Profile をもつ発信者 */
  const forgedOriginatorOp = {
    ...originatorOp,
    core: await signCp(originatorCp, originator.privateKey, signOptions),
  };
  const url = "https://www.example.org/articles/example";
  /** 文書の内容が target と一致したものとする */
  const intact: VerifyIntegrity = async () => ({
    valid: true,
    failedIntegrities: [],
  });

  test("CA の発行者からたどれる文書の OPS だけを検証する", async () => {
    const input = target({
      ops: [staleOp, originatorOp],
      cas: [ca],
      url,
      frameType: "sub_frame",
      verifyIntegrity: intact,
    });
    const shared = await sharedRegistry(registry);

    const full = await verifyDocument(input, {
      registry,
      shared,
      logger: silent,
    });
    // 全件を検証すると、期限の切れた Core Profile で失敗する
    assert(!full.status, "全件の検証は失敗するはず");
    expect(full.errors.map(({ pointer }) => pointer)).toContain(
      "$.originators[0].core",
    );

    const result = await verifyDocument(input, {
      registry,
      shared,
      logger: silent,
      presentation: {},
    });

    assert(result.status, "検証は成功するはず");
    expect(result.outcome.originators[0]).toEqual({ core: null });
    expect(subjectIds(result.outcome.originators)).toEqual([opId.originator]);
    expect(result.outcome).not.toHaveProperty("siteOriginators");
    expect(result.range).toEqual({
      basis: "presentation",
      opIds: [opId.originator],
      pointers: ["$.originators[1]"],
    });
  });

  test("文書の側で見つからない発行者を Site Profile の発信者から探す", async () => {
    const input = target({ cas: [ca], url, verifyIntegrity: intact });
    const shared = await sharedSite(registry, []);
    const siteProfile = { originators: [staleOp, originatorOp], sites: [] };
    expect(unresolvedIssuersOf(input, shared)).toEqual([opId.originator]);

    const withoutSiteProfile = await verifyDocument(input, {
      registry,
      shared,
      logger: silent,
      presentation: {},
    });
    expect(withoutSiteProfile.status).toBe(false);

    const result = await verifyDocument(input, {
      registry,
      shared,
      logger: silent,
      presentation: { siteProfile },
    });

    assert(result.status, "検証は成功するはず");
    expect(result.outcome.siteOriginators?.[0]).toEqual({ core: null });
    expect(subjectIds(result.outcome.siteOriginators ?? [])).toEqual([
      opId.originator,
    ]);
    expect(result.range?.pointers).toEqual(["$.siteOriginators[1]"]);
    expect(result.securingResults.map(({ pointer }) => pointer)).toContain(
      "$.siteOriginators[1].core",
    );
  });

  test("文書の OPS の PA の発行者も、見つからなければ未解決とする", async () => {
    const withoutCertifier = prepareRegistry([authorityOp]);
    if (withoutCertifier instanceof Error) throw withoutCertifier;
    const input = target({ ops: [originatorOp], cas: [ca], url });

    expect(
      unresolvedIssuersOf(input, await sharedRegistry(withoutCertifier)),
    ).toEqual([opId.certifier]);
    expect(unresolvedIssuersOf(input, await sharedRegistry(registry))).toEqual(
      [],
    );
  });

  test("範囲内の発信者の検証に失敗しても、検証範囲を記録する", async () => {
    const inDocument = await verifyDocument(
      target({
        ops: [staleOp, forgedOriginatorOp],
        cas: [ca],
        url,
        frameType: "sub_frame",
      }),
      {
        registry,
        shared: await sharedRegistry(registry),
        logger: silent,
        presentation: {},
      },
    );
    assert(!inDocument.status, "文書の発信者の検証は失敗するはず");
    expect(inDocument.range?.pointers).toEqual(["$.originators[1]"]);

    const inSiteProfile = await verifyDocument(target({ cas: [ca], url }), {
      registry,
      shared: await sharedSite(registry, []),
      logger: silent,
      presentation: {
        siteProfile: { originators: [staleOp, forgedOriginatorOp], sites: [] },
      },
    });
    assert(!inSiteProfile.status, "Site Profile の発信者の検証は失敗するはず");
    expect(inSiteProfile.range?.pointers).toEqual(["$.siteOriginators[1]"]);
  });

  test("Site Profile の発信者の検証には、文書の OPS の発信者を用いない", async () => {
    const withoutCertifier = prepareRegistry([authorityOp]);
    if (withoutCertifier instanceof Error) throw withoutCertifier;
    const partner = await generateKey();
    const partnerId = "dns:partner.example.org";
    const partnerOp = {
      core: await signCp(
        patch(cp, [
          {
            op: "replace",
            path: ["credentialSubject", "id"],
            value: partnerId,
          },
          {
            op: "add",
            path: ["credentialSubject", "jwks", "keys", 0],
            value: partner.publicKey,
          },
        ]),
        authority.privateKey,
        signOptions,
      ),
      annotations: [
        await signJwtVc(
          patch(pa, [
            {
              op: "replace",
              path: ["credentialSubject", "id"],
              value: partnerId,
            },
          ]),
          certifier.privateKey,
          signOptions,
        ),
      ],
    };
    const partnerCa = await signCa(
      patch(article, [
        { op: "replace", path: ["issuer"], value: partnerId },
        {
          op: "replace",
          path: ["credentialSubject", "id"],
          value: "urn:uuid:7a2c1f4e-3b8d-4c5a-9e6f-1d2b3c4a5e6f",
        },
        textTarget,
      ]),
      partner.privateKey,
      signOptions,
    );
    // PA の発行者 (certifier) の OP は文書の OPS にだけあり、文書の範囲に入る
    const input = target({
      ops: [certifierOp, originatorOp],
      cas: [ca, partnerCa],
      url,
      verifyIntegrity: intact,
    });
    const shared = await sharedSite(withoutCertifier, []);
    expect(unresolvedIssuersOf(input, shared)).toEqual([partnerId]);

    const result = await verifyDocument(input, {
      registry: withoutCertifier,
      shared,
      logger: silent,
      presentation: { siteProfile: { originators: [partnerOp], sites: [] } },
    });
    assert(!result.status, "Site Profile の発信者の PA は検証できないはず");
    expect(result.errors.map(({ pointer }) => pointer)).toContain(
      "$.siteOriginators",
    );

    const selfContained = await verifyDocument(input, {
      registry: withoutCertifier,
      shared,
      logger: silent,
      presentation: {
        siteProfile: { originators: [partnerOp, certifierOp], sites: [] },
      },
    });
    expect(selfContained.status).toBe(true);
  });

  test("Web サイトの検証結果なしに Site Profile を渡すと TypeError", async () => {
    await expect(
      verifyDocument(target({ cas: [ca], url }), {
        registry,
        shared: await sharedRegistry(registry),
        logger: silent,
        presentation: { siteProfile: { originators: [], sites: [] } },
      }),
    ).rejects.toThrow(TypeError);
  });
});

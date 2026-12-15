import {
  CredentialsFetchFailed,
  SiteProfileFetchFailed,
} from "@originator-profile/presentation";
import {
  CaInvalid,
  CasVerifyFailed,
  CaVerifyFailed,
  CertificateExpired,
  CertificateNotSupported,
  CoreProfileNotFound,
  OpsVerifyFailed,
  OpVerifyFailed,
  ProblemType,
  SiteProfileVerifyFailed,
} from "@originator-profile/verify";
import assert from "node:assert";
import { describe, test } from "node:test";
import { HtmlFetchFailed, UrlInvalid } from "../errors.js";
import type { CasMonitorVerificationResult } from "../types.js";
import { catalog } from "./catalog.js";
import { diagnose } from "./error-check.js";
import { exitCodeOf, statusOf } from "./summary.js";

const url = "https://example.com/articles/1";
const now = new Date("2026-12-01T00:00:00Z");
const daysLater = (days: number) =>
  new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

/** レジストリの OP 1 件を連結した状態を模す */
const registry = { ops: [{}], decoded: [] } as never;

const ok = (
  overrides: Partial<CasMonitorVerificationResult> = {},
): CasMonitorVerificationResult => ({
  registryOpsResult: registry,
  fetchHtmlResult: "<html></html>",
  spResult: null,
  opsResult: [] as never,
  casResult: [] as never,
  ...overrides,
});

/** 復号済み CA */
const ca = (doc: Record<string, unknown> = {}, extra = {}) => ({
  source: "jwt",
  doc: {
    issuer: "dns:issuer.example.org",
    credentialSubject: { id: "urn:uuid:ca-1" },
    allowedUrl: "https://example.com/articles/*",
    target: [
      {
        type: "TextTargetIntegrity",
        cssSelector: "#main",
        integrity: "sha256-a",
      },
      {
        type: "HtmlTargetIntegrity",
        cssSelector: "#side",
        integrity: "sha256-b",
      },
    ],
    ...doc,
  },
  ...extra,
});

/** VcVerifyFailed / VcDecodeFailed を模す (securing-mechanism は依存に含まれない) */
const vcError = (code: string, cause: Record<string, unknown>) =>
  Object.assign(new Error(code), {
    code,
    result: { source: "jwt", error: Object.assign(new Error("cause"), cause) },
  });

/** 検証済み Core Profile */
const coreOf = (id: string) => ({ doc: { credentialSubject: { id } } });

/** 先頭に連結されるレジストリの OP */
const registryOp = { core: coreOf("dns:registry.example.org") };

/** exp 切れの VcVerifyFailed。JWTExpired は検証前のペイロードを持つ */
const jwtExpired = (exp: Date, id?: string) =>
  vcError("ERR_VC_VERIFY_FAILED", {
    code: "ERR_JWT_EXPIRED",
    payload: {
      exp: exp.getTime() / 1000,
      ...(id && { credentialSubject: { id } }),
    },
  });

const casFailed = (...attestations: Error[]) =>
  new CasVerifyFailed(
    "Content Attestation Set verify failed",
    attestations.map((attestation) => ({ main: true, attestation })) as never,
  );

const checkIdsOf = async (result: CasMonitorVerificationResult) =>
  (await diagnose(result, { url, now })).map((f) => f.checkId);

describe("diagnose: 前提", () => {
  test("REGISTRY_OPS が読み込めなければ、それ以降を判定しない", async () => {
    const result = ok({
      registryOpsResult: new SyntaxError("Unexpected token"),
    });
    assert.deepStrictEqual(await checkIdsOf(result), ["REGISTRY_OPS_INVALID"]);
  });

  test("URL が不正", async () => {
    const result = ok({ fetchHtmlResult: new UrlInvalid("::") });
    assert.deepStrictEqual(await checkIdsOf(result), ["URL_INVALID"]);
  });

  test("HTML の取得失敗は HTTP ステータスを actual に含める", async () => {
    const result = ok({
      fetchHtmlResult: new HtmlFetchFailed("HTTP 404", 404),
    });
    const [finding] = await diagnose(result, { url, now });
    assert.strictEqual(finding.checkId, "HTML_FETCH_FAILED");
    assert.strictEqual(finding.actual, "HTTP 404");
  });

  test("問題がなければ空配列", async () => {
    const result = ok({
      casResult: [{ main: true, attestation: ca() }] as never,
    });
    assert.deepStrictEqual(await checkIdsOf(result), []);
  });
});

describe("diagnose: CAS の取得", () => {
  test("CAS が 0 件なら CAS_NOT_FOUND", async () => {
    assert.deepStrictEqual(await checkIdsOf(ok()), ["CAS_NOT_FOUND"]);
  });

  test("CAS を取得できない", async () => {
    const result = ok({ casResult: new CredentialsFetchFailed("HTTP 500") });
    assert.deepStrictEqual(await checkIdsOf(result), ["CAS_FETCH_FAILED"]);
  });
});

describe("diagnose: CaInvalid", () => {
  const cases: [string, Error, string][] = [
    [
      "復号できない",
      new CaInvalid(
        "Invalid CA",
        vcError("ERR_VC_DECODE_FAILED", { code: "ERR_JWT_INVALID" }),
      ),
      "CA_MALFORMED",
    ],
    [
      "allowedOrigin を含む",
      new CaInvalid(
        "allowedOrigin is not allowed",
        ca({ allowedOrigin: ["https://example.com"] }) as never,
      ),
      "ALLOWED_ORIGIN_DEPRECATED",
    ],
    [
      "allowedUrl がない",
      new CaInvalid(
        "allowedUrl is required",
        ca({ allowedUrl: undefined }) as never,
      ),
      "ALLOWED_URL_MISSING",
    ],
    [
      "target が空",
      new CaInvalid("Target is empty", ca({ target: [] }) as never),
      "TARGET_EMPTY",
    ],
    [
      "いずれにも当てはまらない",
      new CaInvalid("unknown", ca() as never),
      "CA_INVALID",
    ],
  ];
  for (const [name, error, expected] of cases) {
    test(`${name}: ${expected}`, async () => {
      const result = ok({ casResult: casFailed(error) });
      assert.deepStrictEqual(await checkIdsOf(result), [expected]);
    });
  }
});

describe("diagnose: CaVerifyFailed", () => {
  const verifyFailed = (cause: Record<string, unknown>) =>
    new CaVerifyFailed(
      "Content Attestation verify failed",
      vcError("ERR_VC_VERIFY_FAILED", cause) as never,
    );

  const cases: [string, Error, string][] = [
    ["期限切れ", verifyFailed({ code: "ERR_JWT_EXPIRED" }), "CA_EXPIRED"],
    [
      // NOTE: このリポジトリの署名処理は nbf を設定しないため、専用の Check を設けない
      "有効期間の開始前 (nbf)",
      verifyFailed({ code: "ERR_JWT_CLAIM_VALIDATION_FAILED", claim: "nbf" }),
      "CA_VERIFY_FAILED",
    ],
    [
      "署名の不一致",
      verifyFailed({ code: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED" }),
      "CA_SIGNATURE_INVALID",
    ],
    [
      "鍵が見つからない",
      verifyFailed({ code: "ERR_JWKS_NO_MATCHING_KEY" }),
      "CA_SIGNATURE_INVALID",
    ],
    [
      "issuer の不一致",
      verifyFailed({ code: "ERR_JWT_CLAIM_VALIDATION_FAILED", claim: "iss" }),
      "CA_VERIFY_FAILED",
    ],
  ];
  for (const [name, error, expected] of cases) {
    test(`${name}: ${expected}`, async () => {
      const result = ok({ casResult: casFailed(error) });
      assert.deepStrictEqual(await checkIdsOf(result), [expected]);
    });
  }

  test("CA の exp 切れは、JWT のペイロードから期限を取り出す", async () => {
    const error = new CaVerifyFailed(
      "Content Attestation verify failed",
      jwtExpired(daysLater(-2)) as never,
    );
    const [finding] = await diagnose(ok({ casResult: casFailed(error) }), {
      url,
      now,
    });
    assert.deepStrictEqual(
      [finding.checkId, finding.expiryKind, finding.expiresAt],
      ["CA_EXPIRED", "exp", daysLater(-2).toISOString()],
    );
  });

  test("ページの URL が allowedUrl に含まれなければ URL_NOT_ALLOWED", async () => {
    const error = new CaVerifyFailed(
      "URL not allowed",
      ca({ allowedUrl: "https://example.com/news/*" }) as never,
    );
    const [finding] = await diagnose(ok({ casResult: casFailed(error) }), {
      url,
      now,
    });
    assert.strictEqual(finding.checkId, "URL_NOT_ALLOWED");
    assert.strictEqual(finding.expected, "https://example.com/news/*");
    assert.strictEqual(finding.actual, url);
    assert.strictEqual(finding.caId, "urn:uuid:ca-1");
  });

  test("integrity の不一致は、失敗した target ごとに TARGET_DRIFTED", async () => {
    const error = new CaVerifyFailed(
      "Content Attestation Target integrity verification failed for element(s): target[1] Expected: sha256-b, Calculated: sha256-x",
      ca() as never,
    );
    const findings = await diagnose(ok({ casResult: casFailed(error) }), {
      url,
      now,
    });
    assert.deepStrictEqual(
      findings.map((f) => [
        f.checkId,
        f.targetIndex,
        f.cssSelector,
        f.expected,
        f.actual,
      ]),
      [["TARGET_DRIFTED", 1, "#side", "sha256-b", "sha256-x"]],
    );
  });

  test("要素が見つからない target (計算値が空) は TARGET_MISSING", async () => {
    // verify は要素が見つからない場合も不一致として返し、計算値が空になる
    const error = new CaVerifyFailed(
      "Content Attestation Target integrity verification failed for element(s): target[0] Expected: sha256-a, Calculated: , target[1] Expected: sha256-b, Calculated: sha256-x,sha256-y",
      ca() as never,
    );
    const findings = await diagnose(ok({ casResult: casFailed(error) }), {
      url,
      now,
    });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.targetIndex, f.actual]),
      [
        ["TARGET_MISSING", 0, undefined],
        ["TARGET_DRIFTED", 1, "sha256-x,sha256-y"],
      ],
    );
  });

  test("integrity の取得失敗は TARGET_MISSING", async () => {
    const error = new CaVerifyFailed(
      "Content Attestation Target integrity fetch failed for element(s): target[0] Expected: sha256-a, target[1] Expected: sha256-b",
      ca() as never,
    );
    const findings = await diagnose(ok({ casResult: casFailed(error) }), {
      url,
      now,
    });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.targetIndex]),
      [
        ["TARGET_MISSING", 0],
        ["TARGET_MISSING", 1],
      ],
    );
  });

  test("CA の位置を caIndex に含める", async () => {
    const result = ok({
      casResult: new CasVerifyFailed("failed", [
        { main: true, attestation: ca() },
        {
          main: false,
          attestation: new CaInvalid(
            "Target is empty",
            ca({ target: [] }) as never,
          ),
        },
      ] as never),
    });
    const [finding] = await diagnose(result, { url, now });
    assert.strictEqual(finding.caIndex, 1);
  });
});

describe("diagnose: OPS", () => {
  const pa = (doc: Record<string, unknown>) => ({ source: "jwt", doc });
  const opsFailed = (...ops: unknown[]) =>
    new OpsVerifyFailed("Originator Profile Set verify failed", ops as never);
  const opFailed = (result: Record<string, unknown>) =>
    new OpVerifyFailed("Originator Profile verify failed", {
      core: coreOf("dns:media.example.org"),
      ...result,
    } as never);
  const verified = ok({
    casResult: [{ main: true, attestation: ca() }] as never,
  });

  test("PA の validUntil 切れは CERT_EXPIRED、レジストリより後ろの OP は stage が ops", async () => {
    const expired = new CertificateExpired(
      "Certificate expired",
      pa({ validUntil: "2026-01-01T00:00:00Z" }) as never,
    );
    const result = {
      ...verified,
      opsResult: opsFailed(registryOp, opFailed({ annotations: [expired] })),
    };
    const [finding] = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      [
        finding.checkId,
        finding.stage,
        finding.opId,
        finding.opElement,
        finding.elementIndex,
        finding.expiryKind,
        finding.expiresAt,
      ],
      [
        "CERT_EXPIRED",
        "ops",
        "dns:media.example.org",
        "annotations",
        0,
        "validUntil",
        "2026-01-01T00:00:00.000Z",
      ],
    );
  });

  test("PA の有効期間の開始前は CERT_NOT_YET_VALID", async () => {
    const notYet = new CertificateExpired(
      "Certificate not yet valid",
      pa({ validFrom: "2027-01-01T00:00:00Z" }) as never,
    );
    const result = {
      ...verified,
      opsResult: opsFailed(registryOp, opFailed({ annotations: [notYet] })),
    };
    assert.deepStrictEqual(await checkIdsOf(result), ["CERT_NOT_YET_VALID"]);
  });

  test("廃止された Certificate は CERT_NOT_SUPPORTED", async () => {
    const legacy = new CertificateNotSupported(
      "Certificate is not supported. Use Profile Annotation instead.",
      pa({ type: ["VerifiableCredential", "Certificate"] }) as never,
    );
    const result = {
      ...verified,
      opsResult: opsFailed(registryOp, opFailed({ annotations: [{}, legacy] })),
    };
    const [finding] = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      [
        finding.checkId,
        finding.severity,
        finding.opElement,
        finding.elementIndex,
        finding.errorCode,
      ],
      [
        "CERT_NOT_SUPPORTED",
        "critical",
        "annotations",
        1,
        "ERR_CERTIFICATE_NOT_SUPPORTED",
      ],
    );
  });

  test("PA の exp 切れは CERT_EXPIRED ではなく OP_EXPIRED", async () => {
    const result = {
      ...verified,
      opsResult: opsFailed(
        registryOp,
        opFailed({ annotations: [{}, jwtExpired(daysLater(-1))] }),
      ),
    };
    const [finding] = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      [
        finding.checkId,
        finding.opElement,
        finding.elementIndex,
        finding.expiryKind,
        finding.expiresAt,
      ],
      ["OP_EXPIRED", "annotations", 1, "exp", daysLater(-1).toISOString()],
    );
  });

  test("SP と OPS の両方で失敗したレジストリの OP は 1 件にまとめる", async () => {
    // レジストリの OP は SP の発信者と OPS の両方の先頭に連結される
    const registryFailed = () =>
      opFailed({
        core: jwtExpired(daysLater(-1), "dns:registry.example.org"),
      });
    const result = {
      ...verified,
      spResult: new SiteProfileVerifyFailed("Website Profile verify failed", {
        originators: opsFailed(registryFailed()),
        sites: [],
      }),
      opsResult: opsFailed(registryFailed(), coreOf("dns:media.example.org")),
    };
    const findings = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.stage, f.opId]),
      [["OP_EXPIRED", "registry", "dns:registry.example.org"]],
    );
  });

  test("同じ種類の失敗でも、OP が異なれば別の Finding とする", async () => {
    const result = {
      ...verified,
      opsResult: opsFailed(
        registryOp,
        opFailed({ core: jwtExpired(daysLater(-1), "dns:a.example.org") }),
        opFailed({ core: jwtExpired(daysLater(-1), "dns:b.example.org") }),
      ),
    };
    const findings = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.opId]),
      [
        ["OP_EXPIRED", "dns:a.example.org"],
        ["OP_EXPIRED", "dns:b.example.org"],
      ],
    );
  });

  test("Core Profile の exp 切れは、JWT のペイロードから OP の ID を取り出す", async () => {
    const result = {
      ...verified,
      opsResult: opsFailed(
        registryOp,
        opFailed({
          core: jwtExpired(daysLater(-1), "dns:expired.example.org"),
        }),
      ),
    };
    const [finding] = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      [finding.checkId, finding.opElement, finding.opId],
      ["OP_EXPIRED", "core", "dns:expired.example.org"],
    );
  });

  test("レジストリ由来の OP の失敗は stage を registry にする", async () => {
    const result = {
      ...verified,
      opsResult: opsFailed(
        opFailed({
          core: jwtExpired(daysLater(-1), "dns:registry.example.org"),
        }),
      ),
    };
    const [finding] = await diagnose(result, { url, now });
    assert.strictEqual(finding.stage, "registry");
  });

  test("OPS を取得できない", async () => {
    const result = {
      ...verified,
      opsResult: new CredentialsFetchFailed("HTTP 404"),
    };
    assert.deepStrictEqual(await checkIdsOf(result), ["OPS_FETCH_FAILED"]);
  });
});

describe("diagnose: 上流の失敗との紐付け", () => {
  const opsFailed = (...ops: unknown[]) =>
    new OpsVerifyFailed("Originator Profile Set verify failed", ops as never);
  const issuerNotFound = (issuer: string) =>
    new CoreProfileNotFound(
      "Appropriate Core Profile not found",
      ca({ issuer }) as never,
    );
  const paExpired = (id: string) =>
    new OpVerifyFailed("Profile Annotation verify failed", {
      core: coreOf(id),
      annotations: [jwtExpired(daysLater(-1))],
    } as never);

  const causesOf = async (result: CasMonitorVerificationResult) =>
    (await diagnose(result, { url, now }))
      .filter((f) => f.checkId === "CA_ISSUER_NOT_FOUND")
      .map((f) => [f.expected, f.causedBy]);

  test("CA の issuer を含む OPS の失敗を原因とする (issuer 以外の OP の失敗も含む)", async () => {
    const result = ok({
      // dns:a は検証を通過しているが、同じ OPS の dns:b の失敗で OPS 全体が外れる
      opsResult: opsFailed(registryOp, coreOf("dns:a"), paExpired("dns:b")),
      casResult: casFailed(issuerNotFound("dns:a")),
    });
    assert.deepStrictEqual(await causesOf(result), [["dns:a", ["OP_EXPIRED"]]]);
  });

  test("issuer が失敗した SP / OPS のどれにも含まれなければ紐付けない", async () => {
    const result = ok({
      opsResult: opsFailed(registryOp, paExpired("dns:b")),
      casResult: casFailed(issuerNotFound("dns:unknown")),
    });
    assert.deepStrictEqual(await causesOf(result), [
      ["dns:unknown", undefined],
    ]);
  });

  test("OP の ID を特定できない失敗 (取得失敗) は原因の候補とする", async () => {
    const result = ok({
      opsResult: new CredentialsFetchFailed("HTTP 404"),
      casResult: casFailed(issuerNotFound("dns:a")),
    });
    assert.deepStrictEqual(await causesOf(result), [
      ["dns:a", ["OPS_FETCH_FAILED"]],
    ]);
  });
});

describe("diagnose: 通知", () => {
  test("非推奨の target の通知を CA の位置とともに Check にする", async () => {
    const findings = await diagnose(
      ok({ casResult: [{ main: true, attestation: ca() }] as never }),
      {
        url,
        now,
        problems: [
          {
            type: ProblemType.VisibleTextTargetIntegrityDeprecated,
            title: "VisibleTextTargetIntegrity is deprecated",
            pointer: "$.cas[0].attestation",
          },
          // 同じ通知の重複は 1 件にまとめる
          {
            type: ProblemType.VisibleTextTargetIntegrityDeprecated,
            title: "VisibleTextTargetIntegrity is deprecated",
            pointer: "$.cas[0].attestation",
          },
          // 対応する Check がない通知は無視する
          { type: ProblemType.Unspecified, title: "something" },
        ],
      },
    );
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.caIndex]),
      [["VISIBLE_TEXT_TARGET_DEPRECATED", 0]],
    );
  });
});

describe("diagnose: 通知の発生箇所", () => {
  const digestSriMissing = (stage: "sp" | "ops" | "cas", pointer?: string) => ({
    type: ProblemType.DigestSriMissing,
    title: "digestSRI is missing",
    stage,
    ...(pointer && { pointer }),
  });
  const verified = ok({
    casResult: [{ main: true, attestation: ca() }] as never,
  });

  test("OP の画像の通知は ops、CA の画像の通知は cas とし、CA の位置を含める", async () => {
    const findings = await diagnose(verified, {
      url,
      now,
      problems: [
        digestSriMissing("ops", "$.originators[1].annotations[0]"),
        digestSriMissing("cas", "$.cas[2].attestation"),
      ],
    });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.stage, f.caIndex]),
      [
        ["IMAGE_DIGEST_SRI_MISSING", "ops", undefined],
        ["IMAGE_DIGEST_SRI_MISSING", "cas", 2],
      ],
    );
  });

  test("レジストリの OP を指す通知は registry とし、SP と OPS の重複を除く", async () => {
    const findings = await diagnose(verified, {
      url,
      now,
      problems: [
        digestSriMissing("sp", "$.originators[0].media[0]"),
        digestSriMissing("ops", "$.originators[0].media[0]"),
      ],
    });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.stage]),
      [["IMAGE_DIGEST_SRI_MISSING", "registry"]],
    );
  });

  test("位置を持たない SP の通知は sp とする", async () => {
    const findings = await diagnose(verified, {
      url,
      now,
      problems: [digestSriMissing("sp")],
    });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.stage]),
      [["IMAGE_DIGEST_SRI_MISSING", "sp"]],
    );
  });
});

describe("diagnose: SP", () => {
  const verified = { casResult: [{ main: true, attestation: ca() }] as never };

  test("取得失敗は、原因のメッセージを detail に含める", async () => {
    const result = ok({
      ...verified,
      spResult: new SiteProfileFetchFailed("Site Profile fetch failed", {
        error: new Error("HTTP status code 404"),
      }),
    });
    const [finding] = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      [finding.checkId, finding.detail],
      ["SP_FETCH_FAILED", "HTTP status code 404"],
    );
  });

  test("WSP の検証失敗は、失敗した WSP の位置と内側のエラーのメッセージを detail に含める", async () => {
    const result = ok({
      ...verified,
      spResult: new SiteProfileVerifyFailed("Website Profile verify failed", {
        originators: [registryOp],
        sites: [
          { source: "jwt", doc: {} },
          vcError("ERR_VC_VERIFY_FAILED", {
            message: "signature verification failed",
          }),
        ],
      } as never),
    });
    const [finding] = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      [finding.checkId, finding.cause, finding.detail],
      [
        "SP_VERIFY_FAILED",
        "Website Profile verify failed",
        "sites[1]: signature verification failed",
      ],
    );
  });
});

describe("diagnose: 期限の接近", () => {
  test("期限 (exp) まで 30 日以内の CA は CA_EXPIRING", async () => {
    const result = ok({
      casResult: [
        { main: true, attestation: ca({}, { expiredAt: daysLater(10) }) },
        { main: false, attestation: ca({}, { expiredAt: daysLater(60) }) },
      ] as never,
    });
    const findings = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.caIndex, f.expiryKind, f.expiresAt]),
      [["CA_EXPIRING", 0, "exp", daysLater(10).toISOString()]],
    );
  });

  test("しきい値の日数を変更できる", async () => {
    const result = ok({
      casResult: [
        { main: true, attestation: ca({}, { expiredAt: daysLater(10) }) },
      ] as never,
    });
    const findings = await diagnose(result, {
      url,
      now,
      expiringWithinDays: 7,
    });
    assert.deepStrictEqual(findings, []);
  });

  test("PA は exp を OP_EXPIRING、validUntil を CERT_EXPIRING として別々に判定する", async () => {
    const result = ok({
      opsResult: [
        registryOp,
        {
          core: coreOf("dns:media.example.org"),
          annotations: [
            {
              doc: { validUntil: daysLater(20).toISOString() },
              expiredAt: daysLater(5),
            },
          ],
        },
      ] as never,
      casResult: [{ main: true, attestation: ca() }] as never,
    });
    const findings = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.opElement, f.expiryKind, f.expiresAt]),
      [
        ["OP_EXPIRING", "annotations", "exp", daysLater(5).toISOString()],
        [
          "CERT_EXPIRING",
          "annotations",
          "validUntil",
          daysLater(20).toISOString(),
        ],
      ],
    );
  });

  test("レジストリの OP は stage を registry にし、SP と OPS の重複を除く", async () => {
    const registry = {
      core: { ...coreOf("dns:registry.example.org"), expiredAt: daysLater(3) },
    };
    const result = ok({
      spResult: { originators: [registry], sites: [] } as never,
      opsResult: [registry] as never,
      casResult: [{ main: true, attestation: ca() }] as never,
    });
    const findings = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.stage, f.opElement, f.opId]),
      [["OP_EXPIRING", "registry", "core", "dns:registry.example.org"]],
    );
  });
});

describe("diagnose: 検証に失敗した集合の中の期限の接近", () => {
  test("一部の CA が失敗しても、検証を通った CA の期限は元の位置で検出する", async () => {
    const result = ok({
      casResult: casFailed(
        new CaInvalid("Target is empty", ca({ target: [] }) as never),
        ca({}, { expiredAt: daysLater(21) }) as never,
      ),
    });
    const findings = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.caIndex]),
      [
        ["TARGET_EMPTY", 0],
        ["CA_EXPIRING", 1],
      ],
    );
  });

  test("OPS が失敗しても、検証を通った OP と、失敗した OP の検証を通った要素の期限は検出する", async () => {
    const result = ok({
      opsResult: new OpsVerifyFailed("Originator Profile Set verify failed", [
        registryOp,
        { core: { ...coreOf("dns:a"), expiredAt: daysLater(10) } },
        new OpVerifyFailed("Profile Annotation verify failed", {
          core: { ...coreOf("dns:b"), expiredAt: daysLater(20) },
          annotations: [jwtExpired(daysLater(-1))],
        } as never),
      ] as never),
      casResult: [{ main: true, attestation: ca() }] as never,
    });
    const findings = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.opId, f.opElement]),
      [
        ["OP_EXPIRED", "dns:b", "annotations"],
        ["OP_EXPIRING", "dns:a", "core"],
        ["OP_EXPIRING", "dns:b", "core"],
      ],
    );
  });

  test("SP が失敗しても、検証を通った SP の発信者の期限は検出する", async () => {
    const result = ok({
      spResult: new SiteProfileVerifyFailed("Website Profile verify failed", {
        originators: [
          registryOp,
          { core: { ...coreOf("dns:site"), expiredAt: daysLater(10) } },
        ],
        sites: [],
      } as never),
      casResult: [{ main: true, attestation: ca() }] as never,
    });
    const findings = await diagnose(result, { url, now });
    assert.deepStrictEqual(
      findings.map((f) => [f.checkId, f.stage, f.opId]),
      [
        ["SP_VERIFY_FAILED", "sp", undefined],
        ["OP_EXPIRING", "sp", "dns:site"],
      ],
    );
  });
});

describe("diagnose: 並び順", () => {
  test("重大度、発生箇所の順に並べる", async () => {
    const result = ok({
      casResult: new CasVerifyFailed("failed", [
        {
          main: true,
          attestation: new CaInvalid(
            "Target is empty",
            ca({ target: [] }) as never,
          ),
        },
      ] as never),
    });
    const findings = await diagnose(result, {
      url,
      now,
      problems: [
        {
          type: ProblemType.DigestSriMissing,
          title: "digestSRI missing",
          pointer: "$.cas[0].attestation",
        },
      ],
    });
    assert.deepStrictEqual(
      findings.map((f) => f.severity),
      ["critical", "warning"],
    );
  });
});

describe("catalog", () => {
  test("通知に対応する Check の type は重複しない", () => {
    const types = Object.values(catalog).flatMap((entry) =>
      entry.source.kind === "problem" ? [entry.source.type] : [],
    );
    assert.strictEqual(new Set(types).size, types.length);
  });

  test("すべての Check に説明と対処方法がある", () => {
    for (const [checkId, entry] of Object.entries(catalog)) {
      assert.ok(entry.title, `${checkId} の title が空`);
      assert.ok(entry.remediation, `${checkId} の remediation が空`);
    }
  });
});

describe("summary", () => {
  test("状態は最も重い重大度。問題がなければ ok", async () => {
    assert.strictEqual(statusOf([]), "ok");
    const findings = await diagnose(
      ok({
        casResult: [
          { main: true, attestation: ca({}, { expiredAt: daysLater(10) }) },
        ] as never,
      }),
      { url, now },
    );
    assert.strictEqual(statusOf(findings), "warning");
  });

  test("終了コードは critical が 2、major が 1、それ以外は 0", () => {
    assert.strictEqual(exitCodeOf(["ok", "warning", "critical", "major"]), 2);
    assert.strictEqual(exitCodeOf(["ok", "major"]), 1);
    assert.strictEqual(exitCodeOf(["ok", "warning", "deprecation"]), 0);
  });
});

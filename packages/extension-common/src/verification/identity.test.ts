import type { ContentAttestation } from "@originator-profile/model";
import { assert, describe, expect, test } from "vitest";
import {
  dependsOnRenderedResult,
  digestOf,
  earliestExpiration,
  InvalidationType,
  isAllowedUrlConsistent,
  isReusable,
  isSiteProfileReusable,
  isStillValid,
  resolveEntry,
  resolveSiteProfileEntry,
  toInputIdentity,
} from "./identity";
import type {
  DocumentCredentials,
  RegistryEntry,
  SiteProfileEntry,
  VerificationEntry,
} from "./types";

/** 文書から取得したクレデンシャル */
const credentials: DocumentCredentials = {
  ops: [
    {
      source: { kind: "embedded", elementIndex: 0 },
      credential: { core: "eyJ.ops" },
    },
  ],
  cas: [],
};

const url = "https://www.example.org/articles/1";

async function settled(
  overrides: { validUntil?: string; allowedUrl?: string } = {},
): Promise<Extract<VerificationEntry, { state: "settled" }>> {
  const attestation = {
    allowedUrl: overrides.allowedUrl ?? "https://www.example.org/articles/*",
  } as ContentAttestation;
  return {
    state: "settled",
    subject: {
      tabId: 1,
      frameId: 0,
      parentFrameId: -1,
      documentId: "doc",
      frameType: "outermost_frame",
      url,
      origin: "https://www.example.org",
    },
    credentials: {
      ops: credentials.ops.map(({ source }) => ({ source })),
      cas: [],
    },
    result: {
      status: true,
      outcome: { originators: [], cas: [{ main: true, attestation }] },
      securingResults: [],
      warnings: [],
      info: [],
      verifiedAt: "2026-10-01T00:00:00.000Z",
      validUntil: overrides.validUntil,
      scope: ["ca-vc", "allowed-url", "content-integrity", "originator-ops"],
      inputRange: [{ kind: "registry" }, { kind: "document", url }],
    },
    inputIdentity: await toInputIdentity(credentials, url),
  };
}

const now = new Date("2026-10-08T00:00:00.000Z");

describe("isReusable", () => {
  test("入力同一性が保たれていれば再利用できる", async () => {
    const entry = await settled();
    const current = await toInputIdentity(credentials, url);

    expect(await isReusable(entry, current, now)).toBe(true);
  });

  test("保持している判定手段のキーの順序が変わっても再利用できる", async () => {
    const entry = await settled();
    const { cas, ops, targets, evaluatedUrl } = entry.inputIdentity;
    const reordered = {
      ...entry,
      inputIdentity: {
        targets: targets.map(({ pointer, dependency }) => ({
          dependency,
          pointer,
        })),
        evaluatedUrl,
        ops: ops.map(({ source, digest }) => ({ digest, source })),
        cas,
      },
    };
    const current = await toInputIdentity(credentials, url);

    expect(await isReusable(reordered, current, now)).toBe(true);
  });

  test("クレデンシャルの内容が変われば再利用しない", async () => {
    const entry = await settled();
    const current = await toInputIdentity(
      {
        ...credentials,
        ops: [
          {
            source: { kind: "embedded", elementIndex: 0 },
            credential: { core: "eyJ.changed" },
          },
        ],
      },
      url,
    );

    expect(await isReusable(entry, current, now)).toBe(false);
  });

  test("時刻の境界を過ぎていれば再利用しない", async () => {
    const entry = await settled({ validUntil: "2026-10-07T00:00:00.000Z" });
    const current = await toInputIdentity(credentials, url);

    expect(await isReusable(entry, current, now)).toBe(false);
  });

  test("allowedUrl の評価結果が変われば再利用しない", async () => {
    const entry = await settled();
    const current = await toInputIdentity(
      credentials,
      "https://www.example.org/about",
    );

    expect(await isReusable(entry, current, now)).toBe(false);
  });

  test("確定していない状態は再利用しない", async () => {
    const { subject } = await settled();
    const current = await toInputIdentity(credentials, url);

    expect(
      await isReusable({ state: "unverified", subject }, current, now),
    ).toBe(false);
  });
});

describe("isAllowedUrlConsistent", () => {
  test("評価結果が一致すれば URL が変わっても一致とみなす", async () => {
    const entry = await settled();

    expect(
      await isAllowedUrlConsistent(entry, "https://www.example.org/articles/2"),
    ).toBe(true);
    expect(
      await isAllowedUrlConsistent(entry, "https://www.example.org/about"),
    ).toBe(false);
  });
});

describe("resolveEntry", () => {
  test("時刻の境界を過ぎた結果は無効として扱う", async () => {
    const entry = await settled({ validUntil: "2026-10-07T00:00:00.000Z" });

    expect(resolveEntry(entry, now)).toMatchObject({
      state: "invalidated",
      reason: { type: InvalidationType.Expired },
    });
  });

  test("時刻の境界より前の結果はそのまま", async () => {
    const entry = await settled({ validUntil: "2026-10-09T00:00:00.000Z" });

    expect(resolveEntry(entry, now)).toBe(entry);
  });
});

describe("dependsOnRenderedResult", () => {
  test("rendered result に依存する target を含むか", async () => {
    const entry = await settled();

    expect(dependsOnRenderedResult(entry)).toBe(false);
    expect(
      dependsOnRenderedResult({
        ...entry,
        inputIdentity: {
          ...entry.inputIdentity,
          targets: [{ pointer: "$.cas[0]", dependency: "rendered-result" }],
        },
      }),
    ).toBe(true);
  });
});

describe("isStillValid", () => {
  const resultAt = (
    status: boolean,
    ...expiredAt: (string | undefined)[]
  ): RegistryEntry =>
    ({
      status,
      outcome: { originators: [] },
      securingResults: expiredAt.map((value, i) => ({
        pointer: `$.originators[${i}].core`,
        status,
        expiredAt: value,
      })),
      warnings: [],
      info: [],
      errors: [],
    }) as RegistryEntry;

  test("VC が含む情報の有効期間の終了も有効期限に含める", () => {
    const result = resultAt(true, "2026-10-09T00:00:00.000Z");
    expect(
      earliestExpiration({
        ...result,
        securingResults: result.securingResults.map((r) => ({
          ...r,
          validUntil: "2026-10-08T12:00:00.000Z",
        })),
      }),
    ).toBe("2026-10-08T12:00:00.000Z");
  });

  test("用いた VC の最も早い有効期限を求める", () => {
    expect(
      earliestExpiration(
        resultAt(
          true,
          "2026-10-09T00:00:00.000Z",
          undefined,
          "2026-10-07T00:00:00.000Z",
        ),
      ),
    ).toBe("2026-10-07T00:00:00.000Z");
    expect(earliestExpiration(resultAt(true, undefined))).toBeUndefined();
  });

  test("検証を通過した結果は、用いた VC の有効期限がすべて現在時刻より後なら使える", () => {
    expect(
      isStillValid(resultAt(true, "2026-10-09T00:00:00.000Z", undefined), now),
    ).toBe(true);
    expect(
      isStillValid(
        resultAt(true, "2026-10-09T00:00:00.000Z", "2026-10-07T00:00:00.000Z"),
        now,
      ),
    ).toBe(false);
    // 有効期限ちょうどは期限切れとみなす
    expect(isStillValid(resultAt(true, now.toISOString()), now)).toBe(false);
  });

  test("検証を通過しなかった結果は有効期限によらず使える", () => {
    expect(isStillValid(resultAt(false, "2026-10-07T00:00:00.000Z"), now)).toBe(
      true,
    );
  });
});

describe("Site Profile の検証の状態", () => {
  const documentId = "DOCUMENT";
  const settledAt = (validUntil?: string): SiteProfileEntry => ({
    state: "settled",
    origin: "https://www.example.org",
    result: {
      status: true,
      outcome: { originators: [], sites: [] },
      securingResults: [],
      warnings: [],
      info: [],
      verifiedAt: "2026-10-07T00:00:00.000Z",
      validUntil,
      scope: ["sp-vc", "allowed-origin"],
      inputRange: [{ kind: "registry" }, { kind: "site-profile" }],
    },
  });

  test("時刻の境界を過ぎた結果は無効として扱い、再利用しない", () => {
    const entry = settledAt("2026-10-07T12:00:00.000Z");

    expect(resolveSiteProfileEntry(entry, now)).toMatchObject({
      state: "invalidated",
      reason: { type: InvalidationType.Expired },
    });
    expect(isSiteProfileReusable(entry, now, documentId)).toBe(false);
  });

  test("時刻の境界より前の結果はそのまま再利用する", () => {
    const entry = settledAt("2026-10-09T00:00:00.000Z");

    expect(resolveSiteProfileEntry(entry, now)).toBe(entry);
    expect(isSiteProfileReusable(entry, now, documentId)).toBe(true);
  });

  test("提示対象を絞り込んだ結果は、同じ言語で選んだときだけ再利用する", () => {
    const entry = settledAt("2026-10-09T00:00:00.000Z");
    assert(entry.state === "settled");
    const presented: SiteProfileEntry = {
      ...entry,
      result: {
        ...entry.result,
        range: {
          basis: "presentation",
          opIds: [],
          pointers: [],
          language: "ja",
        },
      },
    };

    expect(isSiteProfileReusable(presented, now, documentId, "ja")).toBe(true);
    expect(isSiteProfileReusable(presented, now, documentId, "en-US")).toBe(
      false,
    );
    // 言語を指定しなければ範囲を比べない
    expect(isSiteProfileReusable(presented, now, documentId)).toBe(true);
  });

  test("検証中の結果は再利用しない", () => {
    expect(
      isSiteProfileReusable(
        {
          state: "verifying",
          origin: "https://www.example.org",
          startedAt: "2026-10-08T00:00:00.000Z",
        },
        now,
        documentId,
      ),
    ).toBe(false);
  });

  test("HTTP の応答を得られなかった結果は、取得した文書にだけ再利用する", () => {
    const entry = settledAt("2026-10-09T00:00:00.000Z");
    assert(entry.state === "settled");
    const unanswered: SiteProfileEntry = { ...entry, fetchedBy: documentId };

    expect(isSiteProfileReusable(unanswered, now, documentId)).toBe(true);
    expect(isSiteProfileReusable(unanswered, now, "ANOTHER-DOCUMENT")).toBe(
      false,
    );
  });
});

describe("digestOf", () => {
  test("キーの順序によらず同じダイジェストになる", async () => {
    expect(await digestOf({ originators: [], sites: ["eyJ"] })).toBe(
      await digestOf({ sites: ["eyJ"], originators: [] }),
    );
    expect(await digestOf({ originators: [], sites: ["eyJ"] })).not.toBe(
      await digestOf({ originators: [], sites: ["eyK"] }),
    );
  });
});

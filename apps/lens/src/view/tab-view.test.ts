import {
  InvalidationType,
  type SubscribedTabVerification,
} from "@originator-profile/extension-common";
import { describe, expect, test, vi } from "vitest";
import { tabViewOf } from "./tab-view";
import {
  ca,
  document,
  failure,
  originator,
  problem,
  settled,
  subFrame,
  subscribed,
  success,
  topFrame,
} from "./test-fixtures";

// NOTE: extension-common が読み込む webextension-polyfill は、拡張機能の外では
// 読み込みを拒む。拡張機能の中に見せかける
vi.hoisted(() => {
  Object.assign(globalThis, { chrome: { runtime: { id: "test" } } });
});

const operator = "dns:operator.example";
const publisher = "dns:publisher.example";
const advertiser = "dns:advertiser.example";

const site = (issuer = operator) =>
  success({
    originators: [originator(operator, { name: "operator" })],
    sites: [{ issuer, credentialSubject: { name: "Example Media" } }],
  });

const article = ca(publisher, "urn:uuid:article");
const topDocument = document(
  [originator(publisher, { name: "publisher" })],
  [{ main: true, attestation: article }],
);

const subFrameOf = (documentId: string, frameId: number) => ({
  ...subFrame,
  frameId,
  documentId,
});

/** サブフレームの、広告 1 件を載せた文書 */
const adDocument = (id: string) =>
  document(
    [originator(advertiser, { name: "advertiser" })],
    [{ main: false, attestation: ca(advertiser, id, { type: "OnlineAd" }) }],
  );

const keysOf = (view: ReturnType<typeof tabViewOf>) =>
  view.state === "ready" ? view.contents.map(({ key }) => key) : undefined;

/**
 * Site Profile の取得に失敗したときの検証結果
 * @param detail 失敗の詳細。置いていなければ `HTTP status code 404`
 */
const siteProfileFetchFailed = (detail: string) => ({
  ...failure("ERR_SITE_PROFILE_FETCH_FAILED"),
  errors: [{ ...problem("ERR_SITE_PROFILE_FETCH_FAILED"), detail }],
});

/**
 * 結果を無効にする
 * @param type 無効になった理由
 */
const invalidated = (entry: unknown, type: string = InvalidationType.Expired) =>
  ({
    ...(entry as object),
    state: "invalidated",
    invalidatedAt: "2026-11-10T00:00:00.000Z",
    reason: { type, title: type },
  }) as never;

describe("tabViewOf", () => {
  test("Site Profile が確定するまで読み込み中", () => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [{ frame: topFrame, entry: settled(topFrame, topDocument) }],
      }),
    );
    expect(view).toEqual({ state: "loading", origin: "https://media.example" });
  });

  test("文書を提示できるときは、レジストリが揃うまで読み込み中", () => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [{ frame: topFrame, entry: settled(topFrame, topDocument) }],
        siteProfile: site(),
        registry: null,
      }),
    );
    expect(view.state).toBe("loading");
  });

  test("確定していないサブフレームの文書は、確定するまで提示に加えない", () => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          { frame: topFrame, entry: settled(topFrame, topDocument) },
          {
            frame: subFrame,
            entry: { state: "verifying", subject: subFrame } as never,
          },
        ],
        siteProfile: site(),
      }),
    );
    expect(view.state === "ready" && view.contents).toHaveLength(1);
    expect(view).toMatchObject({ failed: false, pending: true });
  });

  test("運営者と提供者が異なれば、運営者を提示する", () => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [{ frame: topFrame, entry: settled(topFrame, topDocument) }],
        siteProfile: site(),
      }),
    );
    expect(view.state).toBe("ready");
    if (view.state !== "ready") return;
    expect(view.site).toMatchObject({
      state: "present",
      name: "Example Media",
      operator: { id: operator },
    });
    expect(keysOf(view)).toEqual([`${publisher}:urn:uuid:article`]);
    expect(view.issuers.get(publisher)?.media?.credentialSubject.name).toBe(
      "publisher",
    );
    expect(view.failed).toBe(false);
  });

  test("Site Profile の発信者から探した提供者の組織を引く", () => {
    const unverified = { core: null };
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          {
            frame: topFrame,
            entry: settled(
              topFrame,
              success({
                originators: [unverified],
                siteOriginators: [
                  unverified,
                  originator(publisher, { name: "publisher" }),
                ],
                cas: [{ main: true, attestation: article }],
              }),
            ),
          },
        ],
        siteProfile: success({
          originators: [unverified, originator(operator, { name: "operator" })],
          sites: [
            null,
            { issuer: operator, credentialSubject: { name: "Example Media" } },
          ],
        }),
      }),
    );
    expect(view.state).toBe("ready");
    if (view.state !== "ready") return;
    expect(view.site).toMatchObject({
      state: "present",
      name: "Example Media",
      operator: { id: operator },
    });
    expect(view.issuers.get(publisher)?.media?.credentialSubject.name).toBe(
      "publisher",
    );
  });

  test("運営者がメインのコンテンツの提供者と同じなら、サイト名だけを提示する", () => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [{ frame: topFrame, entry: settled(topFrame, topDocument) }],
        siteProfile: site(publisher),
      }),
    );
    expect(view).toMatchObject({
      state: "ready",
      site: { state: "same-as-main", name: "Example Media" },
    });
  });

  test("サブフレームのメインはメインとして扱わず、運営者と比べない", () => {
    const sub = document(
      [originator(publisher, { name: "publisher" })],
      [{ main: true, attestation: article }],
    );
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          {
            frame: topFrame,
            entry: settled(topFrame, document([], [])),
          },
          { frame: subFrame, entry: settled(subFrame, sub) },
        ],
        siteProfile: site(publisher),
      }),
    );
    expect(view).toMatchObject({
      state: "ready",
      contents: [{ main: false }],
      site: { state: "present", operator: { id: publisher } },
    });
  });

  test("Site Profile を置いていなければ、運営者を確認できないことを示す", () => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          {
            frame: topFrame,
            entry: settled(topFrame, topDocument, { usesSiteProfile: false }),
          },
        ],
        siteProfile: siteProfileFetchFailed("HTTP status code 404"),
      }),
    );
    expect(view).toMatchObject({
      state: "ready",
      site: { state: "absent" },
      failed: false,
    });
  });

  test.each(["HTTP status code 500", "Failed to fetch"])(
    "Site Profile を取得できなければ (%s)、運営者を確認できないとし、失敗があることを示し、コンテンツは提示する",
    (detail) => {
      const view = tabViewOf(
        1,
        subscribed({
          frames: [
            {
              frame: topFrame,
              entry: settled(topFrame, topDocument, { usesSiteProfile: false }),
            },
          ],
          siteProfile: siteProfileFetchFailed(detail),
        }),
      );
      expect(view).toMatchObject({
        state: "ready",
        site: { state: "absent" },
        failed: true,
      });
      expect(keysOf(view)).toEqual([`${publisher}:urn:uuid:article`]);
    },
  );

  test.each(["ERR_SITE_PROFILE_VERIFY_FAILED", "ERR_SITE_PROFILE_INVALID"])(
    "Site Profile が %s なら運営者を確認できないとし、コンテンツは提示する",
    (code) => {
      const view = tabViewOf(
        1,
        subscribed({
          frames: [
            {
              frame: topFrame,
              entry: settled(topFrame, topDocument, { usesSiteProfile: false }),
            },
          ],
          siteProfile: failure(code),
        }),
      );
      expect(view).toMatchObject({
        state: "ready",
        site: { state: "absent" },
        failed: true,
      });
      expect(keysOf(view)).toEqual([`${publisher}:urn:uuid:article`]);
    },
  );

  test("Site Profile の結果が無効になれば、運営者を確認できないとする", () => {
    const subscription = subscribed({
      frames: [{ frame: topFrame, entry: settled(topFrame, topDocument) }],
      siteProfile: site(),
    });
    const verification = subscription.verification;
    if (!verification) throw new Error("verification not found");
    const view = tabViewOf(1, {
      ...subscription,
      verification: {
        ...verification,
        siteProfile: invalidated(verification.siteProfile),
      },
    });
    expect(view).toMatchObject({
      state: "ready",
      site: { state: "absent" },
      failed: true,
    });
  });

  test("Site Profile も CA も無ければ、どちらも無いことを示す", () => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          {
            frame: topFrame,
            entry: settled(topFrame, document([], []), {
              usesSiteProfile: false,
            }),
          },
        ],
        siteProfile: siteProfileFetchFailed("HTTP status code 404"),
      }),
    );
    expect(view).toMatchObject({
      state: "ready",
      site: { state: "absent" },
      contents: [],
      failed: false,
    });
  });

  test.each([
    "ERR_ORIGINATOR_PROFILE_SET_INVALID",
    "ERR_ORIGINATOR_PROFILE_SET_VERIFY_FAILED",
    "ERR_CONTENT_ATTESTATION_SET_VERIFY_FAILED",
  ])(
    "トップレベル文書が %s ならメインは無いとし、サブフレームのコンテンツは提示する",
    (code) => {
      const view = tabViewOf(
        1,
        subscribed({
          frames: [
            { frame: topFrame, entry: settled(topFrame, failure(code)) },
            {
              frame: subFrame,
              entry: settled(subFrame, adDocument("urn:uuid:ad")),
            },
          ],
          siteProfile: site(),
        }),
      );
      expect(view).toMatchObject({ state: "ready", failed: true });
      expect(keysOf(view)).toEqual([`${advertiser}:urn:uuid:ad`]);
    },
  );

  test.each(["Expired", "AllowedUrlChanged"] as const)(
    "トップレベル文書の結果が検証し直さない理由 (%s) で無効になれば、メインは無いとし、失敗があることを示す",
    (reason) => {
      const view = tabViewOf(
        1,
        subscribed({
          frames: [
            {
              frame: topFrame,
              entry: invalidated(
                settled(topFrame, topDocument),
                InvalidationType[reason],
              ),
            },
          ],
          siteProfile: site(),
        }),
      );
      expect(view).toMatchObject({
        state: "ready",
        contents: [],
        failed: true,
        pending: false,
      });
    },
  );

  test.each(["InputChanged", "SiteProfileUpdated"] as const)(
    "トップレベル文書の結果が検証し直すのを待つ理由 (%s) で無効になれば、メインは無いとし、失敗とせず検証が終わっていないとする",
    (reason) => {
      const view = tabViewOf(
        1,
        subscribed({
          frames: [
            {
              frame: topFrame,
              entry: invalidated(
                settled(topFrame, topDocument),
                InvalidationType[reason],
              ),
            },
          ],
          siteProfile: site(),
        }),
      );
      expect(view).toMatchObject({
        state: "ready",
        contents: [],
        failed: false,
        pending: true,
      });
    },
  );

  // NOTE: 失敗した文書のコンテンツは、ほかの文書の失敗の種類や並び順によらず
  // 提示しない (最初の失敗だけを見ると、後ろの失敗を見落とす)
  test.each([
    [
      "ERR_ORIGINATOR_PROFILE_SET_INVALID",
      "ERR_CONTENT_ATTESTATION_SET_VERIFY_FAILED",
    ],
    [
      "ERR_CONTENT_ATTESTATION_SET_VERIFY_FAILED",
      "ERR_ORIGINATOR_PROFILE_SET_INVALID",
    ],
  ])(
    "サブフレームが %s と %s で失敗したら、成功したサブフレームのコンテンツだけを提示し、失敗があることを示す",
    (first, second) => {
      const [a, b, c] = [
        subFrameOf("a", 1),
        subFrameOf("b", 2),
        subFrameOf("c", 3),
      ];
      const view = tabViewOf(
        1,
        subscribed({
          frames: [
            { frame: topFrame, entry: settled(topFrame, topDocument) },
            { frame: a, entry: settled(a, failure(first)) },
            { frame: b, entry: settled(b, failure(second)) },
            { frame: c, entry: settled(c, adDocument("urn:uuid:c")) },
          ],
          siteProfile: site(),
        }),
      );
      expect(keysOf(view)).toEqual([
        `${publisher}:urn:uuid:article`,
        `${advertiser}:urn:uuid:c`,
      ]);
      expect(view).toMatchObject({ failed: true });
    },
  );

  test("トップレベル文書が失敗していても、失敗したサブフレームのコンテンツは提示しない", () => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          {
            frame: topFrame,
            entry: settled(
              topFrame,
              failure("ERR_ORIGINATOR_PROFILE_SET_INVALID"),
            ),
          },
          {
            frame: subFrame,
            entry: settled(
              subFrame,
              failure("ERR_CONTENT_ATTESTATION_SET_VERIFY_FAILED"),
            ),
          },
        ],
        siteProfile: site(),
      }),
    );
    expect(view).toMatchObject({
      state: "ready",
      site: { state: "present" },
      contents: [],
    });
  });

  test("結果が無効になったサブフレームのコンテンツは提示しない", () => {
    const [a, b] = [subFrameOf("a", 1), subFrameOf("b", 2)];
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          { frame: topFrame, entry: settled(topFrame, topDocument) },
          {
            frame: a,
            entry: invalidated(settled(a, adDocument("urn:uuid:a"))),
          },
          { frame: b, entry: settled(b, adDocument("urn:uuid:b")) },
        ],
        siteProfile: site(),
      }),
    );
    expect(keysOf(view)).toEqual([
      `${publisher}:urn:uuid:article`,
      `${advertiser}:urn:uuid:b`,
    ]);
  });

  test.each(["Expired", "AllowedUrlChanged"] as const)(
    "検証し直さない無効 (%s) は、失敗があることを示す",
    (reason) => {
      const view = tabViewOf(
        1,
        subscribed({
          frames: [
            { frame: topFrame, entry: settled(topFrame, topDocument) },
            {
              frame: subFrame,
              entry: invalidated(
                settled(subFrame, adDocument("urn:uuid:ad")),
                InvalidationType[reason],
              ),
            },
          ],
          siteProfile: site(),
        }),
      );
      expect(view).toMatchObject({
        state: "ready",
        failed: true,
        pending: false,
      });
    },
  );

  test.each([
    ["InputChanged", topFrame],
    ["SiteProfileUpdated", topFrame],
    ["InputChanged", subFrame],
  ] as const)(
    "検証し直すのを待つ無効 (%s) は、失敗とせず検証が終わっていないとする",
    (reason, frame) => {
      const entryOf = (f: typeof topFrame, document: unknown) =>
        f === frame
          ? invalidated(settled(f, document), InvalidationType[reason])
          : settled(f, document);
      const view = tabViewOf(
        1,
        subscribed({
          frames: [
            { frame: topFrame, entry: entryOf(topFrame, topDocument) },
            {
              frame: subFrame,
              entry: entryOf(subFrame, adDocument("urn:uuid:ad")),
            },
          ],
          siteProfile: site(),
        }),
      );
      expect(view).toMatchObject({
        state: "ready",
        failed: false,
        pending: true,
      });
    },
  );

  test("レジストリの検証に失敗すれば、どのコンテンツも提示しない", () => {
    const code = "ERR_ORIGINATOR_PROFILE_SET_VERIFY_FAILED";
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          { frame: topFrame, entry: settled(topFrame, failure(code)) },
          { frame: subFrame, entry: settled(subFrame, failure(code)) },
        ],
        siteProfile: failure("ERR_SITE_PROFILE_VERIFY_FAILED"),
        registry: failure(code),
      }),
    );
    expect(view).toMatchObject({
      state: "ready",
      site: { state: "absent" },
      contents: [],
      failed: true,
    });
  });

  test("レジストリの発信者の OP ID を持つ", () => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [{ frame: topFrame, entry: settled(topFrame, topDocument) }],
        siteProfile: site(),
        registry: success({
          originators: [originator("dns:registry.example"), { core: null }],
        }),
      }),
    );
    expect(view).toMatchObject({
      state: "ready",
      registry: ["dns:registry.example"],
    });
  });

  test("トップレベル文書に届かなければ、運営者もコンテンツも無いことを示す", () => {
    const unreachable: SubscribedTabVerification = { error: new Error() };
    expect(tabViewOf(1, unreachable)).toMatchObject({
      state: "ready",
      site: { state: "absent" },
      contents: [],
      failed: false,
    });
  });

  test("fenced frame の CA は提示しない", () => {
    const fenced = { ...subFrame, frameType: "fenced_frame" as const };
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          { frame: topFrame, entry: settled(topFrame, topDocument) },
          { frame: fenced, entry: settled(fenced, adDocument("urn:uuid:ad")) },
        ],
        siteProfile: site(),
      }),
    );
    expect(view.state === "ready" && view.contents).toHaveLength(1);
  });

  test("fenced frame の文書は、失敗も検証中も数えない", () => {
    const [failed, verifying] = [
      { ...subFrameOf("failed", 1), frameType: "fenced_frame" as const },
      { ...subFrameOf("verifying", 2), frameType: "fenced_frame" as const },
    ];
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          { frame: topFrame, entry: settled(topFrame, topDocument) },
          {
            frame: failed,
            entry: settled(
              failed,
              failure("ERR_ORIGINATOR_PROFILE_SET_INVALID"),
            ),
          },
          {
            frame: verifying,
            entry: { state: "verifying", subject: verifying } as never,
          },
        ],
        siteProfile: site(),
      }),
    );
    expect(view).toMatchObject({
      state: "ready",
      failed: false,
      pending: false,
    });
  });
});

describe("main プロパティの無い CA", () => {
  const publisherOp = originator(publisher, { name: "publisher" });

  /** トップレベル文書に main なしの CA を置いたときの、各コンテンツのメインかどうか */
  const mainsOf = (attestations: unknown[]) => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          {
            frame: topFrame,
            entry: settled(
              topFrame,
              document(
                [publisherOp],
                attestations.map((attestation) => ({
                  main: false,
                  attestation,
                })),
              ),
            ),
          },
        ],
        siteProfile: site(publisher),
      }),
    );
    return view.state === "ready" ? view.contents.map(({ main }) => main) : [];
  };

  test("トップレベル文書の CA が Article の一つだけなら、メインとみなす", () => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          {
            frame: topFrame,
            entry: settled(
              topFrame,
              document([publisherOp], [{ main: false, attestation: article }]),
            ),
          },
        ],
        siteProfile: site(publisher),
      }),
    );
    expect(view).toMatchObject({
      state: "ready",
      contents: [{ main: true }],
      site: { state: "same-as-main" },
    });
  });

  test("Article がほかの CA と一緒にあれば、メインとみなさない", () => {
    expect(
      mainsOf([article, ca(advertiser, "urn:uuid:ad", { type: "OnlineAd" })]),
    ).toEqual([false, false]);
  });

  test("Article が二つあれば、どちらもメインとみなさない", () => {
    expect(mainsOf([article, ca(publisher, "urn:uuid:other")])).toEqual([
      false,
      false,
    ]);
  });

  test("CA が Article 以外の一つだけなら、メインとみなさない", () => {
    expect(
      mainsOf([ca(publisher, "urn:uuid:advertorial", { type: "Advertorial" })]),
    ).toEqual([false]);
  });

  test("サブフレームの CA が Article の一つだけでも、メインとみなさない", () => {
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          { frame: topFrame, entry: settled(topFrame, document([], [])) },
          {
            frame: subFrame,
            entry: settled(
              subFrame,
              document([publisherOp], [{ main: false, attestation: article }]),
            ),
          },
        ],
        siteProfile: site(publisher),
      }),
    );
    expect(view).toMatchObject({
      state: "ready",
      contents: [{ main: false }],
      site: { state: "present" },
    });
  });

  test("fenced frame の中の iframe の文書も、提示せず、失敗も検証中も数えない", () => {
    const fenced = {
      ...subFrameOf("fenced", 1),
      frameType: "fenced_frame" as const,
    };
    const [failed, verifying, ad] = [
      { ...subFrameOf("failed", 2), parentFrameId: 1 },
      { ...subFrameOf("verifying", 3), parentFrameId: 1 },
      { ...subFrameOf("ad", 4), parentFrameId: 1 },
    ];
    const view = tabViewOf(
      1,
      subscribed({
        frames: [
          { frame: topFrame, entry: settled(topFrame, topDocument) },
          { frame: fenced },
          {
            frame: failed,
            entry: settled(
              failed,
              failure("ERR_ORIGINATOR_PROFILE_SET_INVALID"),
            ),
          },
          {
            frame: verifying,
            entry: { state: "verifying", subject: verifying } as never,
          },
          { frame: ad, entry: settled(ad, adDocument("urn:uuid:ad")) },
        ],
        siteProfile: site(),
      }),
    );
    expect(view).toMatchObject({
      state: "ready",
      failed: false,
      pending: false,
    });
    expect(keysOf(view)).toEqual([`${publisher}:urn:uuid:article`]);
  });
});

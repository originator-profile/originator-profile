import { describe, expect, test, vi } from "vitest";
import type { Content } from "./contents";
import { launcherOf, siteProfileRemainingOf } from "./launcher";
import type { SiteView, TabView } from "./tab-view";
import { origin, subFrame, topFrame } from "./test-fixtures";

// NOTE: extension-common が読み込む webextension-polyfill は、拡張機能の外では
// 読み込みを拒む。拡張機能の中に見せかける
vi.hoisted(() => {
  Object.assign(globalThis, { chrome: { runtime: { id: "test" } } });
});

type Ready = Extract<TabView, { state: "ready" }>;

const content = (main: boolean, frame = topFrame) =>
  ({
    key: `${main}:${frame.documentId}`,
    main,
    frames: [frame],
  }) as unknown as Content;

const view = ({
  site = { state: "absent" },
  contents = [],
  failed = false,
  pending = false,
}: {
  site?: SiteView;
  contents?: Content[];
  failed?: boolean;
  pending?: boolean;
}): Ready => ({
  state: "ready",
  tabId: 1,
  site,
  contents,
  issuers: new Map(),
  originators: [],
  failed,
  pending,
});

const present: SiteView = {
  state: "present",
  name: "Example Media",
  operator: { id: "dns:operator.example", annotations: [] },
};

describe("launcherOf", () => {
  test.each([
    [
      "Site Profile とメインを確認",
      view({ site: present, contents: [content(true)] }),
      { icon: "level-2", tooltip: "Launcher_SiteAndMain" },
    ],
    [
      "Site Profile を確認し、メインは確認できない (ほかのコンテンツの有無によらない)",
      view({ site: present, contents: [content(false)] }),
      { icon: "level-2", tooltip: "Launcher_SiteOnly" },
    ],
    [
      "メインを確認し、Site Profile は確認できない",
      view({ contents: [content(true)] }),
      { icon: "level-2", tooltip: "Launcher_MainOnly" },
    ],
    [
      "ページ本体のメイン以外のコンテンツだけを確認",
      view({ contents: [content(false), content(false, subFrame)] }),
      { icon: "level-2", tooltip: "Launcher_PageContentOnly" },
    ],
    [
      "確認に失敗した",
      view({ contents: [content(false, subFrame)], failed: true }),
      { icon: "level-1", tooltip: "Launcher_Failed" },
    ],
    [
      "Site Profile を確認できても、トップレベル文書の確認に失敗した",
      view({ site: present, failed: true }),
      { icon: "level-1", tooltip: "Launcher_Failed" },
    ],
    [
      "埋め込みのコンテンツにだけある",
      view({ contents: [content(false, subFrame)] }),
      { icon: "level-1", tooltip: "Launcher_EmbeddedOnly" },
    ],
    [
      "出どころの情報が無い",
      view({}),
      { icon: "level-1", tooltip: "Launcher_NoOrigin" },
    ],
    [
      "検証し直すのを待っていても、検証の失敗がある",
      view({ failed: true, pending: true }),
      { icon: "level-1", tooltip: "Launcher_Failed" },
    ],
  ])("%s", (_, ready, expected) => {
    expect(launcherOf(ready)).toEqual(expected);
  });

  test.each([
    ["読み込み中", { state: "loading" } as const],
    [
      "トップレベル文書を検証し直すのを待っている",
      view({ site: present, contents: [content(true)], pending: true }),
    ],
  ])("%s なら決めない", (_, tab) => {
    expect(launcherOf(tab)).toBeUndefined();
  });

  test("Site Profile が期限を過ぎても確定しなければ、読み込み中でも確認できなかったとする", () => {
    expect(
      launcherOf({ state: "loading" }, { siteProfileOverdue: true }),
    ).toEqual({ icon: "level-1", tooltip: "Launcher_Failed" });
  });
});

describe("siteProfileRemainingOf", () => {
  const now = new Date("2026-12-15T00:00:10.000Z");
  const verifying = (startedAt: string) =>
    ({ state: "verifying", origin, startedAt }) as const;

  test("検証中なら、取得を始めてから 10 秒までの残り時間を返す", () => {
    expect(
      siteProfileRemainingOf(verifying("2026-12-15T00:00:07.000Z"), now),
    ).toBe(7_000);
    expect(
      siteProfileRemainingOf(verifying("2026-12-15T00:00:00.000Z"), now),
    ).toBe(0);
    expect(
      siteProfileRemainingOf(verifying("2026-12-14T23:59:58.000Z"), now),
    ).toBe(-2_000);
  });

  test("検証中でなければ返さない", () => {
    expect(siteProfileRemainingOf(undefined, now)).toBeUndefined();
    expect(
      siteProfileRemainingOf(
        { state: "settled", origin, result: {} } as never,
        now,
      ),
    ).toBeUndefined();
  });
});

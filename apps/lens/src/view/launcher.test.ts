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
  registry: [],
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
      { icon: "level-2", tooltip: "Launcher_SiteAndProviders" },
    ],
    [
      "Site Profile とメイン以外のコンテンツを確認",
      view({ site: present, contents: [content(false)] }),
      { icon: "level-2", tooltip: "Launcher_SiteAndSomeProviders" },
    ],
    [
      "Site Profile と、サブフレームのコンテンツを確認",
      view({ site: present, contents: [content(false, subFrame)] }),
      { icon: "level-2", tooltip: "Launcher_SiteAndSomeProviders" },
    ],
    [
      "Site Profile だけを確認",
      view({ site: present }),
      { icon: "level-2", tooltip: "Launcher_SiteOnly" },
    ],
    [
      "メインを確認し、Site Profile は確認できない",
      view({ contents: [content(true), content(false, subFrame)] }),
      { icon: "level-2", tooltip: "Launcher_ProvidersOnly" },
    ],
    [
      "トップレベル文書のメイン以外のコンテンツだけを確認",
      view({ contents: [content(false)] }),
      { icon: "level-2", tooltip: "Launcher_SomeProvidersOnly" },
    ],
    [
      "サブフレームのコンテンツだけを確認",
      view({ contents: [content(false, subFrame)] }),
      { icon: "level-2", tooltip: "Launcher_SomeProvidersOnly" },
    ],
    [
      "Site Profile とメインを確認できても、検証の失敗がある",
      view({ site: present, contents: [content(true)], failed: true }),
      { icon: "level-1", tooltip: "Launcher_Failed" },
    ],
    [
      "検証の終わっていない文書があっても、検証の失敗がある",
      view({ failed: true, pending: true }),
      { icon: "level-1", tooltip: "Launcher_Failed" },
    ],
    [
      "Site Profile も CA も無い",
      view({}),
      { icon: "level-1", tooltip: "Launcher_NoInformation" },
    ],
  ])("%s", (_, ready, expected) => {
    expect(launcherOf(ready)).toEqual(expected);
  });

  test.each([
    ["読み込み中", { state: "loading" } as const],
    [
      "検証の終わっていない文書がある",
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

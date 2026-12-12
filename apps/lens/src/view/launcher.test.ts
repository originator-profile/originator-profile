import { describe, expect, test } from "vitest";
import type { Content } from "./contents";
import { launcherOf } from "./launcher";
import type { SiteView, TabView } from "./tab-view";
import { subFrame, topFrame } from "./test-fixtures";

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
});

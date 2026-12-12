import type { TabView } from "./tab-view";

/** ランチャーアイコンの種類。画像のファイル名 `icons/<icon>-<size>.png` に用いる */
export type LauncherIcon =
  /** Site Profile か CA のどれかを確認でき、検証の失敗が 1 つも無い */
  | "level-2"
  /** Site Profile も CA も無いか、検証の失敗がある */
  | "level-1";

/** ランチャーアイコンとツールチップ */
export type Launcher = {
  icon: LauncherIcon;
  /** ツールチップの文言のキー */
  tooltip: string;
};

type Ready = Extract<TabView, { state: "ready" }>;

/**
 * ランチャーアイコンとツールチップを決める
 *
 * サブフレームの文書も含めて判定する。どれかの検証に失敗していれば、ほかに確認
 * できたものがあってもレベル1にする。失敗が無ければ、すべての文書の検証が
 * 終わるまで決めない。
 * @param view タブの表示
 * @returns 決められなければ undefined
 */
export function launcherOf(view: TabView): Launcher | undefined {
  if (view.state !== "ready") return undefined;
  if (view.failed) return { icon: "level-1", tooltip: "Launcher_Failed" };
  if (view.pending) return undefined;
  return confirmedLauncherOf(view);
}

/**
 * 検証に失敗の無いタブの、ランチャーアイコンとツールチップを、確認できたもので
 * 上から順に判定して決める。サブフレームのコンテンツはメイン以外のコンテンツと
 * して扱う
 */
function confirmedLauncherOf({ site, contents }: Ready): Launcher {
  const hasSite = site.state !== "absent";
  const hasMain = contents.some(({ main }) => main);
  const hasContent = contents.length > 0;

  if (hasSite && hasMain) {
    return { icon: "level-2", tooltip: "Launcher_SiteAndProviders" };
  }
  if (hasSite && hasContent) {
    return { icon: "level-2", tooltip: "Launcher_SiteAndSomeProviders" };
  }
  if (hasSite) return { icon: "level-2", tooltip: "Launcher_SiteOnly" };
  if (hasMain) return { icon: "level-2", tooltip: "Launcher_ProvidersOnly" };
  if (hasContent) {
    return { icon: "level-2", tooltip: "Launcher_SomeProvidersOnly" };
  }
  return { icon: "level-1", tooltip: "Launcher_NoInformation" };
}

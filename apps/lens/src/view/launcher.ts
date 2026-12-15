import type { TabView } from "./tab-view";

type Ready = Extract<TabView, { state: "ready" }>;

/** ランチャーアイコンの種類。画像のファイル名 `icons/<icon>-<size>.png` に用いる */
export type LauncherIcon =
  /** Site Profile かページ本体のコンテンツを確認でき、無効なものが無い */
  | "level-2"
  /** 出どころが無いか、埋め込みのコンテンツにだけあるか、無効なものがある */
  | "level-1";

/** ランチャーアイコンとツールチップ */
export type Launcher = {
  icon: LauncherIcon;
  /** ツールチップの文言のキー */
  tooltip: string;
};

/**
 * ランチャーアイコンとツールチップを決める
 *
 * Site Profile かトップレベル文書の検証に失敗していれば、ほかに確認できたものが
 * あってもレベル1にする。失敗が無ければ、検証が終わるまで決めない。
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
 * 検証に失敗の無いタブの、ランチャーアイコンとツールチップを、トップレベル文書で
 * 確認できたもので上から順に判定して決める
 */
function confirmedLauncherOf({ site, contents }: Ready): Launcher {
  const hasSite = site.state !== "absent";
  const hasMain = contents.some(({ main }) => main);
  const hasPageContent = contents.some(({ frames }) =>
    frames.some(({ frameType }) => frameType === "outermost_frame"),
  );

  if (hasSite && hasMain) {
    return { icon: "level-2", tooltip: "Launcher_SiteAndMain" };
  }
  if (hasSite) return { icon: "level-2", tooltip: "Launcher_SiteOnly" };
  if (hasMain) return { icon: "level-2", tooltip: "Launcher_MainOnly" };
  if (hasPageContent) {
    return { icon: "level-2", tooltip: "Launcher_PageContentOnly" };
  }
  if (contents.length > 0) {
    return { icon: "level-1", tooltip: "Launcher_EmbeddedOnly" };
  }
  return { icon: "level-1", tooltip: "Launcher_NoOrigin" };
}

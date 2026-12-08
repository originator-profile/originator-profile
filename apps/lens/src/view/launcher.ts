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
 * トップレベル文書を対象に、上から順に判定して決める。Site Profile かトップレベル
 * 文書の検証に失敗していれば、ほかに確認できたものがあってもレベル1にする。
 * @param view タブの表示
 */
export function launcherOf({ site, contents, failed }: Ready): Launcher {
  const hasSite = site.state !== "absent";
  const hasMain = contents.some(({ main }) => main);
  const hasPageContent = contents.some(({ frames }) =>
    frames.some(({ frameType }) => frameType === "outermost_frame"),
  );

  if (failed) return { icon: "level-1", tooltip: "Launcher_Failed" };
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

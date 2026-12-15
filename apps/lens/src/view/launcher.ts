import {
  SITE_PROFILE_TIMEOUT_MS,
  type SiteProfileEntry,
} from "@originator-profile/extension-common";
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

const failed: Launcher = { icon: "level-1", tooltip: "Launcher_Failed" };

/**
 * 検証中の Site Profile を、取得できなかったとみなすまでの残り時間
 * @param entry Site Profile の検証の状態
 * @param now 現在時刻
 * @returns 残り時間 (ミリ秒)。0 以下なら過ぎている。検証中でなければ undefined
 */
export function siteProfileRemainingOf(
  entry: SiteProfileEntry | undefined,
  now: Date,
): number | undefined {
  if (entry?.state !== "verifying") return undefined;
  return Date.parse(entry.startedAt) + SITE_PROFILE_TIMEOUT_MS - now.getTime();
}

/**
 * ランチャーアイコンとツールチップを決める
 *
 * Site Profile かトップレベル文書の検証に失敗していれば、ほかに確認できたものが
 * あってもレベル1にする。失敗が無ければ、検証が終わるまで決めない。ただし
 * Site Profile が期限を過ぎても確定しなければ、取得できなかったとしてレベル1にする。
 * @param view タブの表示
 * @param options.siteProfileOverdue Site Profile が期限を過ぎても確定していないか
 * @returns 決められなければ undefined
 */
export function launcherOf(
  view: TabView,
  { siteProfileOverdue = false }: { siteProfileOverdue?: boolean } = {},
): Launcher | undefined {
  if (siteProfileOverdue) return failed;
  if (view.state !== "ready") return undefined;
  if (view.failed) return failed;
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

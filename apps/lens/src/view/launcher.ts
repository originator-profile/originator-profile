import {
  SITE_PROFILE_TIMEOUT_MS,
  type SiteProfileEntry,
} from "@originator-profile/extension-common";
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
 * サブフレームの文書も含めて判定する。どれかの検証に失敗していれば、ほかに確認
 * できたものがあってもレベル1にする。失敗が無ければ、すべての文書の検証が
 * 終わるまで決めない。ただし Site Profile が期限を過ぎても確定しなければ、
 * 取得できなかったとしてレベル1にする。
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

import {
  readTabVerification,
  type VerificationEntry,
} from "@originator-profile/extension-common";
import { opensInPopup } from "../utils/opens-in-popup";
import {
  launcherOf,
  siteProfileRemainingOf,
  type LauncherIcon,
} from "../view/launcher";
import { tabViewOf } from "../view/tab-view";

const DOCUMENT_PREFIX = "verification:document:";
const TAB_PREFIX = "verification:tab:";

/** 検証結果ストアの値の変化が属するタブ。タブに属さなければ undefined */
function tabIdOf(
  key: string,
  { newValue }: chrome.storage.StorageChange,
): number | undefined {
  if (key.startsWith(TAB_PREFIX)) return Number(key.slice(TAB_PREFIX.length));
  if (key.startsWith(DOCUMENT_PREFIX)) {
    return (newValue as VerificationEntry | undefined)?.subject.tabId;
  }
  return undefined;
}

const setIcon = (tabId: number, icon: LauncherIcon) =>
  chrome.action.setIcon({
    tabId,
    path: {
      48: `icons/${icon}-48x48.png`,
      128: `icons/${icon}-128x128.png`,
    },
  });

/**
 * タブごとの、Site Profile の期限に判定し直すタイマー
 *
 * NOTE: 期限を過ぎても検証結果ストアは変わらないため、判定し直す契機を自分で作る
 */
const deadlines = new Map<number, ReturnType<typeof setTimeout>>();

/** Site Profile の期限が来たら判定し直す。それまでのタイマーは取り消す */
function updateAt(tabId: number, delay: number) {
  clearTimeout(deadlines.get(tabId));
  deadlines.set(
    tabId,
    setTimeout(() => {
      deadlines.delete(tabId);
      void updateLauncher(tabId).catch((error: unknown) => {
        console.warn(`Failed to update the launcher for tab ${tabId}:`, error);
      });
    }, delay),
  );
}

/**
 * ランチャーアイコンとツールチップを、タブの検証の状態に合わせる
 *
 * 検証の結果が確定していなければ、アイコンもツールチップも変えない。ページを遷移
 * するとブラウザがどちらも既定 (レベル1、拡張機能名) に戻すため、遷移した後は
 * 確定するまで既定になる。
 *
 * NOTE: 確定するまで前のページのアイコンを保ってはならない。検証が走らないページや
 * 確定しないページに、前のページの結果が残る
 * @param tabId タブID
 */
async function updateLauncher(tabId: number): Promise<void> {
  const verification = await readTabVerification(tabId);
  const view = tabViewOf(tabId, {
    verification,
    reachable: verification.frames.map(({ frame }) => frame.documentId),
  });
  const remaining = siteProfileRemainingOf(
    verification.siteProfile,
    new Date(),
  );
  if (remaining !== undefined && remaining > 0) updateAt(tabId, remaining);
  const launcher = launcherOf(view, {
    siteProfileOverdue: remaining !== undefined && remaining <= 0,
  });
  if (!launcher) return;
  const { icon, tooltip } = launcher;
  // NOTE: Android 版 Firefox は action のタイトルをメニューの項目名にする
  const prefix = opensInPopup()
    ? `${chrome.i18n.getMessage("extensionName")}: `
    : "";
  await Promise.all([
    setIcon(tabId, icon),
    chrome.action.setTitle({
      tabId,
      title: prefix + chrome.i18n.getMessage(tooltip),
    }),
  ]);
}

/** 変化した検証の状態に関わるタブ */
async function affectedTabIds(
  changes: Record<string, chrome.storage.StorageChange>,
): Promise<Set<number>> {
  const entries = Object.entries(changes).filter(([key]) =>
    key.startsWith("verification:"),
  );
  // NOTE: Site Profile とレジストリの結果はタブに属さないため、すべてのタブを見直す
  const shared = entries.some(
    ([key]) => !key.startsWith(DOCUMENT_PREFIX) && !key.startsWith(TAB_PREFIX),
  );
  if (shared) {
    const tabs = await chrome.tabs.query({});
    return new Set(tabs.flatMap(({ id }) => (id === undefined ? [] : [id])));
  }
  return new Set(
    entries.flatMap(([key, change]) => {
      const tabId = tabIdOf(key, change);
      return tabId === undefined || Number.isNaN(tabId) ? [] : [tabId];
    }),
  );
}

/**
 * 検証結果ストアの変化と Site Profile の期限を受けて、ランチャーアイコンと
 * ツールチップを更新する (Service Worker で呼ぶ)
 */
export function setupLauncher() {
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "session") return;
    for (const tabId of await affectedTabIds(changes)) {
      void updateLauncher(tabId).catch((error: unknown) => {
        console.warn(`Failed to update the launcher for tab ${tabId}:`, error);
      });
    }
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    clearTimeout(deadlines.get(tabId));
    deadlines.delete(tabId);
  });
}

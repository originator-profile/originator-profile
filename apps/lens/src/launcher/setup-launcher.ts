import {
  PersistentMap,
  readTabVerification,
  type VerificationEntry,
} from "@originator-profile/extension-common";
import { launcherOf, type LauncherIcon } from "../view/launcher";
import { tabViewOf } from "../view/tab-view";
import { launcherMessenger } from "./protocol";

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

/**
 * タブごとに最後に確定したランチャーアイコン
 *
 * NOTE: ブラウザはページを遷移するとタブのアイコンを既定 (レベル1) に戻す。検証の
 * 結果が確定するまでの間にちらつかないよう、検証される文書が表示されたと content
 * script が知らせてきたときに設定し直す。遷移したときに設定し直してはならない。
 * content script の動かないページ (エラーページやブラウザ内部のページ) には結果が
 * 届かず、前のページのアイコンが残ってしまう
 */
const lastIcons = new PersistentMap<LauncherIcon>("launcherIcons");

const setIcon = (tabId: number, icon: LauncherIcon) =>
  chrome.action.setIcon({
    tabId,
    path: {
      48: `icons/${icon}-48x48.png`,
      128: `icons/${icon}-128x128.png`,
    },
  });

/**
 * ランチャーアイコンとツールチップを、タブの検証の状態に合わせる
 *
 * 検証の結果が確定していなければ、アイコンは最後に確定したものから変えない。
 * @param tabId タブID
 */
async function updateLauncher(tabId: number): Promise<void> {
  const verification = await readTabVerification(tabId);
  const view = tabViewOf(tabId, {
    verification,
    reachable: verification.frames.map(({ frame }) => frame.documentId),
  });
  const launcher = launcherOf(view);
  if (!launcher) {
    await chrome.action.setTitle({
      tabId,
      title: chrome.i18n.getMessage("extensionName"),
    });
    return;
  }
  const { icon, tooltip } = launcher;
  await lastIcons.load();
  // NOTE: 遷移でブラウザが既定に戻したアイコンは restoreIcon が最後に確定したもの
  // へ設定し直すため、最後に確定したものと同じなら設定し直さなくてよい
  const changed = lastIcons.get(tabId) !== icon;
  if (changed) lastIcons.set(tabId, icon);
  await Promise.all([
    changed ? setIcon(tabId, icon) : undefined,
    chrome.action.setTitle({ tabId, title: chrome.i18n.getMessage(tooltip) }),
  ]);
}

/** 最後に確定したアイコンを設定し直す */
async function restoreIcon(tabId: number): Promise<void> {
  await lastIcons.load();
  const icon = lastIcons.get(tabId);
  if (icon) await setIcon(tabId, icon);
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
 * 検証結果ストアの変化と文書の表示を受けて、ランチャーアイコンとツールチップを
 * 更新する (Service Worker で呼ぶ)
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
  launcherMessenger.onMessage("documentShown", ({ sender }) => {
    const tabId = sender.tab?.id;
    if (tabId === undefined) return;
    void restoreIcon(tabId).catch((error: unknown) => {
      console.warn(`Failed to restore the launcher for tab ${tabId}:`, error);
    });
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void lastIcons
      .load()
      .then(() => lastIcons.delete(tabId))
      .catch((error: unknown) => {
        console.warn(`Failed to forget the launcher for tab ${tabId}:`, error);
      });
  });
}

import {
  PersistentMap,
  readTabVerification,
  type VerificationEntry,
} from "@originator-profile/extension-common";
import { launcherOf, type LauncherIcon } from "../view/launcher";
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

/**
 * タブごとに最後に確定したランチャーアイコン
 *
 * NOTE: ブラウザはページを遷移するとタブのアイコンを既定に戻す。検証の結果が
 * 確定するまでの間にアイコンがちらつかないよう、遷移の直後に設定し直す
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
  if (view.state !== "ready") {
    await chrome.action.setTitle({
      tabId,
      title: chrome.i18n.getMessage("extensionName"),
    });
    return;
  }
  const { icon, tooltip } = launcherOf(view);
  await lastIcons.load();
  lastIcons.set(tabId, icon);
  await Promise.all([
    setIcon(tabId, icon),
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
 * 検証結果ストアの変化とページの遷移を受けて、ランチャーアイコンとツールチップを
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
  chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
    if (frameId !== 0) return;
    void restoreIcon(tabId).catch((error: unknown) => {
      console.warn(`Failed to restore the launcher for tab ${tabId}:`, error);
    });
  });
  chrome.tabs.onRemoved.addListener(async (tabId) => {
    await lastIcons.load();
    lastIcons.delete(tabId);
  });
}

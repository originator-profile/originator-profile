import { getAllFrames } from "../utils/frames";
import { originOf } from "../utils/origin";
import { verificationMessenger } from "./events";
import {
  isSiteProfileFor,
  isSiteProfileReusable,
  resolveEntry,
  resolveSiteProfileEntry,
} from "./identity";
import { documentKey, registryKey, siteProfileKey } from "./store";
import type {
  FrameVerification,
  RegistryEntry,
  SiteProfileEntry,
  TabVerification,
  VerificationEntry,
} from "./types";

type SettledSiteProfile = Extract<SiteProfileEntry, { state: "settled" }>;

/**
 * トップレベル文書の検証の状態
 * @param verification タブが表示している文書群の検証の状態
 */
export const topFrameOf = (
  verification?: TabVerification,
): FrameVerification | undefined =>
  verification?.frames.find(
    ({ frame }) => frame.frameType === "outermost_frame",
  );

/**
 * タブが表示している文書群の検証の状態を読む
 *
 * 表示中の文書の documentId と一致する結果だけを返す。Site Profile の結果は、
 * トップレベル文書に用いてよいものだけを返す。
 * @param tabId タブID
 */
export async function readTabVerification(
  tabId: number,
): Promise<TabVerification> {
  const frames = await getAllFrames(tabId);
  const top = frames.find(({ frameType }) => frameType === "outermost_frame");
  const keys = [
    registryKey,
    ...frames.map(({ documentId }) => documentKey(documentId)),
  ];
  if (top) keys.push(siteProfileKey(originOf(top.url)));
  const stored = keys.length > 0 ? await chrome.storage.session.get(keys) : {};

  const now = new Date();
  const storedSiteProfile =
    top &&
    (stored[siteProfileKey(originOf(top.url))] as SiteProfileEntry | undefined);
  const siteProfile =
    top &&
    storedSiteProfile &&
    isSiteProfileFor(storedSiteProfile, top.documentId)
      ? storedSiteProfile
      : undefined;
  return {
    frames: frames.map((frame) => {
      const entry = stored[documentKey(frame.documentId)] as
        | VerificationEntry
        | undefined;
      return { frame, entry: entry && resolveEntry(entry, now) };
    }),
    siteProfile: siteProfile && resolveSiteProfileEntry(siteProfile, now),
    registry: stored[registryKey] as RegistryEntry | undefined,
  };
}

/**
 * タブが表示している文書群の検証の状態の変化を購読する
 * @param tabId タブID
 * @param onChange 状態が変わるたびに呼ばれる。読み出しに失敗したらエラーを渡す
 * @returns 購読の解除
 */
export function watchTabVerification(
  tabId: number,
  onChange: (verification: TabVerification | Error) => void,
): () => void {
  let disposed = false;
  let scheduled = false;
  const update = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      readTabVerification(tabId).then(
        (verification) => !disposed && onChange(verification),
        (error: unknown) =>
          !disposed &&
          onChange(error instanceof Error ? error : new Error(String(error))),
      );
    });
  };

  const onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    if (area !== "session") return;
    if (Object.keys(changes).some((key) => key.startsWith("verification:"))) {
      update();
    }
  };
  const onNavigation = (details: { tabId: number }) => {
    if (details.tabId === tabId) update();
  };
  const navigationEvents = [
    chrome.webNavigation.onCommitted,
    chrome.webNavigation.onDOMContentLoaded,
    chrome.webNavigation.onCompleted,
  ];

  chrome.storage.onChanged.addListener(onStorageChanged);
  for (const event of navigationEvents) event.addListener(onNavigation);
  update();

  return () => {
    disposed = true;
    chrome.storage.onChanged.removeListener(onStorageChanged);
    for (const event of navigationEvents) event.removeListener(onNavigation);
  };
}

/**
 * タブ内の文書の検証を Service Worker に求める
 * @param tabId タブID
 * @param options.force 保持している結果を再利用せずに検証し直すか
 * @returns 検証を求められた (content script に到達できた) 文書と、タブが読み込み中か
 */
export function requestTabVerification(
  tabId: number,
  options: { force?: boolean } = {},
): Promise<{ reachable: string[]; loading: boolean }> {
  return verificationMessenger.sendMessage("verifyTab", {
    tabId,
    force: options.force ?? false,
  });
}

/**
 * トップレベル文書の Site Profile の検証結果を待つ上限 (ミリ秒)
 *
 * Site Profile は素朴な JSON の応答なので、遅い回線でもこの時間を過ぎて確定しない
 * ことは、取得できなかったものとみなす
 */
export const SITE_PROFILE_TIMEOUT_MS = 10_000;

/**
 * タブのトップレベル文書のオリジンの Site Profile の検証結果を待って読む
 * @param tabId タブID
 * @param timeoutMs 待つ上限 (ミリ秒)
 */
export async function waitForTabSiteProfile(
  tabId: number,
  timeoutMs = SITE_PROFILE_TIMEOUT_MS,
): Promise<SettledSiteProfile> {
  const top = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
  if (!top) throw new Error("No response from top level frame");
  const key = siteProfileKey(originOf(top.url));

  let cleanup = () => {};
  const changed = new Promise<SettledSiteProfile>((resolve, reject) => {
    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      const entry = area === "session" ? changes[key]?.newValue : undefined;
      if (
        isSiteProfileReusable(
          entry as SiteProfileEntry,
          new Date(),
          top.documentId,
        )
      ) {
        resolve(entry as SettledSiteProfile);
      }
    };
    const timer = setTimeout(() => {
      reject(
        new Error(`Timed out waiting for the Site Profile of tab ${tabId}`),
      );
    }, timeoutMs);
    chrome.storage.onChanged.addListener(onChanged);
    cleanup = () => {
      clearTimeout(timer);
      chrome.storage.onChanged.removeListener(onChanged);
    };
  });

  try {
    const stored = await chrome.storage.session.get(key);
    // NOTE: 確定していない結果、時刻の境界を過ぎた結果、別の文書が HTTP の応答を
    // 得られなかった結果は使わず、Service Worker が検証するのを待つ
    const entry = stored[key] as SiteProfileEntry | undefined;
    return isSiteProfileReusable(entry, new Date(), top.documentId)
      ? entry
      : await changed;
  } finally {
    cleanup();
  }
}

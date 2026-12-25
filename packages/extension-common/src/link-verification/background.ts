import { normalizeUrl } from "../utils/navigation-state";
import { linkVerificationMessenger } from "./events";
import {
  createLinkVerificationHandlers,
  restoreVerificationFromCache,
} from "./handlers";
import {
  ensureStateLoaded,
  navigationStartedAt,
  newTabMatcher,
  pendingOpIdVerification,
  verificationCache,
  verificationResults,
} from "./state";
import type { LinkVerificationResult, WarningUrlBuilder } from "./types";

/** 広告リンク検証の Service Worker 側イベント配線を登録する */
export function setupLinkVerification(buildWarningUrl: WarningUrlBuilder) {
  const {
    handleAdClicked,
    handleNavigationCommitted,
    handleNavigationStarted,
    handleTabOpened,
    handleVerification,
  } = createLinkVerificationHandlers(buildWarningUrl);

  // タブが閉じられたとき、メモリリーク防止のために状態をクリーンアップ
  chrome.tabs.onRemoved.addListener(async (tabId) => {
    await ensureStateLoaded();
    navigationStartedAt.delete(tabId);
    pendingOpIdVerification.delete(tabId);
    verificationResults.delete(tabId);
    verificationCache.delete(tabId);
    newTabMatcher.forget(tabId);
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type !== "clearPendingVerification") return false;

    // 送信元が拡張機能の Warning ページであることを検証
    const isFromExtension = sender.url?.startsWith(chrome.runtime.getURL(""));
    if (!isFromExtension) {
      sendResponse({ success: false, reason: "unauthorized sender" });
      return;
    }
    const tabId = sender.tab?.id;
    if (tabId === undefined) {
      sendResponse({ success: false, reason: "no tab id" });
      return;
    }

    // NOTE: 状態を読み込む前に delete しても PersistentMap は何もしないため、
    // Service Worker が停止したあとに警告ページから届いた場合に待ち状態が消えず、
    // 遷移先で再び警告が出る。true を返して非同期で応答する
    void ensureStateLoaded().then(() => {
      pendingOpIdVerification.delete(tabId);
      sendResponse({ success: true });
    });
    return true;
  });

  chrome.webNavigation.onCreatedNavigationTarget.addListener(
    async ({
      sourceTabId,
      sourceFrameId,
      tabId,
    }: {
      // NOTE: Firefox は、拡張機能のポップアップから開いたタブには付けない
      sourceTabId?: number;
      sourceFrameId: number;
      tabId: number;
    }) => {
      await ensureStateLoaded();
      if (sourceTabId === undefined) return;
      handleTabOpened({
        tabId: sourceTabId,
        frameId: sourceFrameId,
        newTabId: tabId,
      });
    },
  );

  linkVerificationMessenger.onMessage("adClicked", async ({ data, sender }) => {
    await ensureStateLoaded();
    if (sender.tab?.id && sender.frameId !== undefined) {
      handleAdClicked({
        tabId: sender.tab.id,
        frameId: sender.frameId,
        context: {
          source: data.source,
          expectedOperator: data.expectedOperator,
        },
        sourceUrl: sender.tab.url,
        occurredAt: data.occurredAt,
      });
    }
  });

  linkVerificationMessenger.onMessage(
    "getVerificationResult",
    async ({ data: tabId }) => {
      await ensureStateLoaded();
      return (
        verificationResults.get(tabId) ??
        ({ status: "none" } satisfies LinkVerificationResult)
      );
    },
  );

  chrome.webNavigation.onBeforeNavigate.addListener(async (details) => {
    await ensureStateLoaded();
    if (details.frameId !== 0) return;
    handleNavigationStarted(details.tabId, details.timeStamp);
  });

  chrome.webNavigation.onCommitted.addListener(async (details) => {
    await ensureStateLoaded();
    if (details.frameId !== 0) return;
    newTabMatcher.forget(details.tabId);
    handleNavigationCommitted(details.tabId);

    const isFromAddressBar =
      details.transitionQualifiers.includes("from_address_bar");
    const isForwardBack = details.transitionQualifiers.includes("forward_back");
    const isBookmark = details.transitionType === "auto_bookmark";
    const isReload = details.transitionType === "reload";
    const isClientRedirect =
      details.transitionQualifiers.includes("client_redirect");
    const isServerRedirect =
      details.transitionQualifiers.includes("server_redirect");

    const isTypedOrGenerated = [
      "typed",
      "generated",
      "keyword",
      "keyword_generated",
    ].includes(details.transitionType);

    // 明示的な手動操作やリロードの場合はキャンセル
    if (isFromAddressBar || isForwardBack || isBookmark || isReload) {
      pendingOpIdVerification.delete(details.tabId);
      return;
    }

    // typedやgenerated（外部アプリからのリンク等含む）でも、
    // リダイレクト（window.open() 等で付与されることが多い）を伴わない場合は手動遷移とみなしてキャンセル
    if (isTypedOrGenerated && !isClientRedirect && !isServerRedirect) {
      pendingOpIdVerification.delete(details.tabId);
      return;
    }
  });

  chrome.webNavigation.onCompleted.addListener(async (details) => {
    await ensureStateLoaded();
    if (details.frameId !== 0) return;
    if (details.url.startsWith(chrome.runtime.getURL(""))) return;

    // Navigate したら結果をリセット
    verificationResults.delete(details.tabId);

    const pending = pendingOpIdVerification.get(details.tabId);
    // NOTE: openedNewTab が残っていれば、クリックの前から読み込んでいた元ページの完了である
    if (pending && !pending.openedNewTab) {
      if (
        pending.warnedUrl &&
        normalizeUrl(pending.warnedUrl) !== normalizeUrl(details.url)
      ) {
        // 警告画面から別のURLへ手動ナビゲートした（または新規タブで別URLを開いた）場合は、検証フローを中止する
        pendingOpIdVerification.delete(details.tabId);
        restoreVerificationFromCache(details.tabId, details.url);
        return;
      }

      await handleVerification({
        tabId: details.tabId,
        url: details.url,
        context: pending,
        sourceUrl: pending.sourceUrl,
        isNewTab: pending.isNewTab,
      });
    } else {
      // 保留中の検証がない場合（戻る/進むなど）はキャッシュから復元
      restoreVerificationFromCache(details.tabId, details.url);
    }
  });
}

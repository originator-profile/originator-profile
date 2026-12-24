import { isExpired } from "@originator-profile/core";
import { buildWarningSearchParams } from "../utils/warning-params";
import { CLICK_EFFECT_MS } from "./new-tab-matcher";
import {
  newTabMatcher,
  pendingOpIdVerification,
  verificationCache,
  verificationInProgress,
  verificationResults,
} from "./state";
import type {
  ExecuteWarningRedirectParams,
  HandleAdClickedParams,
  HandleTabOpenedParams,
  HandleVerificationParams,
  PendingVerificationData,
  WarningUrlBuilder,
} from "./types";
import { getVerificationResult } from "./verification";

/** リンク検証のハンドラを作る */
export function createLinkVerificationHandlers(
  buildWarningUrl: WarningUrlBuilder,
) {
  /**
   * 検証失敗時に警告ページへリダイレクトする
   * @param params - リダイレクト情報
   */
  const executeWarningRedirect = ({
    tabId,
    result,
    destinationUrl,
    sourceUrl,
    isNewTab,
  }: ExecuteWarningRedirectParams) => {
    const warningUrl = buildWarningUrl(
      buildWarningSearchParams({
        destinationUrl,
        reason: result.reason ?? "Unknown Error",
        sourceOrg: result.source?.name,
        expectedOrg: result.expectedOperator?.name,
        actualOrg: result.actualOperator?.name,
        sourceUrl,
        isNewTab,
      }),
    );
    void chrome.scripting.executeScript({
      target: { tabId },
      func: (destination) => {
        window.location.replace(destination);
      },
      args: [warningUrl],
    });
  };

  /**
   * ページ読み込み完了時にOPID検証を実行し、不一致の場合は警告ページへリダイレクトする
   * @param params - 検証に必要な情報
   */
  const handleVerification = async ({
    tabId,
    url,
    context,
    sourceUrl,
    isNewTab,
  }: HandleVerificationParams) => {
    if (verificationInProgress.has(tabId)) return;
    verificationInProgress.add(tabId);
    try {
      const result = await getVerificationResult(tabId, context);
      verificationResults.set(tabId, result);

      // 履歴ナビゲーション用に結果をキャッシュ
      verificationCache.update(tabId, (current) => ({
        ...(current ?? {}),
        [url]: result,
      }));

      if (result.status !== "matched") {
        executeWarningRedirect({
          tabId,
          result,
          destinationUrl: url,
          sourceUrl,
          isNewTab,
        });
        // 警告を出したURLを記録し、ユーザーが手動で別のURLへ移動した際にpendingを解除できるようにする
        pendingOpIdVerification.set(tabId, {
          ...context,
          warnedUrl: url,
          sourceUrl,
          isNewTab,
        });
        return;
      }

      pendingOpIdVerification.delete(tabId);
    } finally {
      verificationInProgress.delete(tabId);
    }
  };

  /** 広告クリックの検証情報を、そのリンクが開いた新規タブに紐付ける */
  const handOver = (click: PendingVerificationData, newTabId: number) => {
    const { source, expectedOperator, sourceUrl } = click;
    const context = { source, expectedOperator };
    pendingOpIdVerification.set(newTabId, {
      ...context,
      sourceUrl,
      isNewTab: true,
    });
    // 新規タブが既に読み込み完了している場合、onCompleted は既に通過済みなので
    // ここで即座に検証を実行する（レースコンディション対策）
    void chrome.tabs
      .get(newTabId)
      .then(async (tab) => {
        if (!pendingOpIdVerification.get(newTabId)) return;
        if (
          tab.status === "complete" &&
          tab.url &&
          // NOTE: Firefox は、遷移を始める前の新規タブの about:blank も complete にする
          tab.url !== "about:blank" &&
          !tab.url.startsWith(chrome.runtime.getURL(""))
        ) {
          await handleVerification({
            tabId: newTabId,
            url: tab.url,
            context,
            sourceUrl,
            isNewTab: true,
          });
        }
      })
      .catch(() => {
        // タブが既に閉じられている場合は無視
      });
  };

  /**
   * 広告クリックを処理し、検証情報をタブに紐付ける
   *
   * リンクが新規タブを開くかは、クリックの時点ではわからない。同一タブで遷移すると
   * みなして元タブに紐付けておき、新規タブが開いたら {@link handleTabOpened} で移す。
   * @param params - 広告クリック情報
   */
  const handleAdClicked = ({
    tabId,
    frameId,
    context,
    sourceUrl,
  }: HandleAdClickedParams) => {
    const click = { ...context, sourceUrl, clickedAt: Date.now() };
    const newTabId = newTabMatcher.clicked(tabId, frameId, click);
    if (newTabId === undefined) {
      pendingOpIdVerification.set(tabId, click);
    } else {
      handOver(click, newTabId);
    }
  };

  /**
   * リンクから新規タブが開いたことを処理する
   *
   * 広告リンクから開いたのなら、検証情報を元タブから新規タブに移す。
   * @param params - 開いた新規タブの情報
   */
  const handleTabOpened = ({
    tabId,
    frameId,
    newTabId,
  }: HandleTabOpenedParams) => {
    const click = newTabMatcher.opened(tabId, frameId, newTabId);
    if (!click) return;
    // NOTE: 元タブに紐付いているのが、別の広告のクリックなら残す
    if (pendingOpIdVerification.get(tabId)?.clickedAt === click.clickedAt) {
      pendingOpIdVerification.delete(tabId);
    }
    handOver(click, newTabId);
  };

  /**
   * タブのトップレベル文書の遷移が始まったことを処理する
   *
   * 何も開かなかった広告クリックの検証情報を、時間が経った後の無関係な遷移に使わない。
   * @param tabId - 遷移が始まったタブID
   */
  const handleNavigationStarted = (tabId: number) => {
    const pending = pendingOpIdVerification.get(tabId);
    if (pending?.clickedAt === undefined) return;
    const { clickedAt, ...rest } = pending;
    if (Date.now() - clickedAt > CLICK_EFFECT_MS) {
      pendingOpIdVerification.delete(tabId);
    } else {
      // NOTE: 広告の遷移先が時間をかけて転送しても検証できるよう、時刻は一度だけ見る
      pendingOpIdVerification.set(tabId, rest);
    }
  };

  return {
    handleAdClicked,
    handleNavigationStarted,
    handleTabOpened,
    handleVerification,
  };
}

export const restoreVerificationFromCache = (tabId: number, url: string) => {
  const cached = verificationCache.get(tabId)?.[url];
  if (cached && !(cached.validUntil && isExpired(cached.validUntil))) {
    verificationResults.set(tabId, cached);
  }
};

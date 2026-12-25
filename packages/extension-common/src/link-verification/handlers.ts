import { isExpired } from "@originator-profile/core";
import { buildWarningSearchParams } from "../utils/warning-params";
import { CLICK_EFFECT_MS } from "./new-tab-matcher";
import {
  navigationStartedAt,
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

/**
 * 新規タブも開いたクリックの通知が届いてから、元タブの遷移が始まるまでの猶予（ミリ秒）
 *
 * NOTE: 元タブは遷移しないのが普通なので、その後の広告と無関係な遷移を検証しないよう短くする
 */
const SOURCE_TAB_EFFECT_MS = 1_000;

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
   * リンクが新規タブを開くかは、クリックの時点ではわからない。元タブに紐付けておき、
   * 新規タブが開いたら {@link handleTabOpened} で新規タブにも渡す。
   * @param params - 広告クリック情報
   */
  const handleAdClicked = ({
    tabId,
    frameId,
    context,
    sourceUrl,
    occurredAt,
  }: HandleAdClickedParams) => {
    const click = { ...context, sourceUrl, occurredAt, clickedAt: Date.now() };
    const newTabIds = newTabMatcher.clicked(tabId, frameId, click);
    pendingOpIdVerification.set(tabId, {
      ...click,
      ...(newTabIds.length > 0 && { openedNewTab: true }),
    });
    for (const newTabId of newTabIds) handOver(click, newTabId);
  };

  /**
   * 広告リンクから新規タブが開いたら、検証情報を新規タブに渡す
   *
   * NOTE: 新規タブを開きながら元タブも遷移するリンクがあるため、元タブにも残す
   * @param params - 開いた新規タブの情報
   */
  const handleTabOpened = ({
    tabId,
    frameId,
    newTabId,
  }: HandleTabOpenedParams) => {
    const click = newTabMatcher.opened(tabId, frameId, newTabId);
    if (!click) return;
    if (pendingOpIdVerification.get(tabId)?.clickedAt === click.clickedAt) {
      pendingOpIdVerification.set(tabId, { ...click, openedNewTab: true });
    }
    handOver(click, newTabId);
  };

  /**
   * 何も開かなかった広告クリックの検証情報を、時間が経った後の無関係な遷移に使わない
   * @param tabId - 遷移が始まったタブID
   * @param startedAt - 遷移が始まった時刻
   */
  const handleNavigationStarted = (tabId: number, startedAt: number) => {
    navigationStartedAt.set(tabId, startedAt);
    const pending = pendingOpIdVerification.get(tabId);
    if (pending?.clickedAt === undefined) return;
    const { clickedAt, occurredAt: _, openedNewTab, ...rest } = pending;
    const limit = openedNewTab ? SOURCE_TAB_EFFECT_MS : CLICK_EFFECT_MS;
    if (Date.now() - clickedAt > limit) {
      pendingOpIdVerification.delete(tabId);
    } else {
      // NOTE: 広告の遷移先が時間をかけて転送しても検証できるよう、時刻は一度だけ見る
      pendingOpIdVerification.set(tabId, rest);
    }
  };

  /**
   * クリックの通知より先に始まっていた元タブの遷移を、検証の対象にする
   *
   * クリックそのものより先に始まっていれば、広告と無関係な遷移なので対象にしない。
   * @param tabId - 遷移が確定したタブID
   */
  const handleNavigationCommitted = (tabId: number) => {
    const pending = pendingOpIdVerification.get(tabId);
    if (!pending?.openedNewTab) return;
    const { clickedAt: _, occurredAt = 0, openedNewTab: __, ...rest } = pending;
    if ((navigationStartedAt.get(tabId) ?? 0) < occurredAt) {
      pendingOpIdVerification.delete(tabId);
    } else {
      pendingOpIdVerification.set(tabId, rest);
    }
  };

  return {
    handleAdClicked,
    handleNavigationCommitted,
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

import { PersistentMap } from "../utils/persistent-map";
import { NewTabMatcher } from "./new-tab-matcher";
import type {
  LinkVerificationResult,
  PendingVerificationData,
  VerificationCacheData,
} from "./types";

export const pendingOpIdVerification =
  new PersistentMap<PendingVerificationData>("pendingOpIdVerification");

export const verificationResults = new PersistentMap<LinkVerificationResult>(
  "verificationResults",
);

export const verificationCache = new PersistentMap<VerificationCacheData>(
  "verificationCache",
);

let loading: Promise<void> | undefined;

/**
 * 永続化された状態の読み込みを保証する
 *
 * NOTE: モジュール評価時に読み込むと、この状態を使わないコンテンツスクリプトでも
 * chrome.storage を叩くことになるため、最初に必要になった時点で始める
 */
export const ensureStateLoaded = (): Promise<void> => {
  loading ??= Promise.all([
    pendingOpIdVerification.load(),
    verificationResults.load(),
    verificationCache.load(),
  ]).then(() => undefined);
  return loading;
};

/** 広告リンクのクリックと、そのリンクが開いた新規タブの対応付け */
export const newTabMatcher = new NewTabMatcher<PendingVerificationData>();

// handleVerification の二重実行を防止するガード
export const verificationInProgress = new Set<number>();

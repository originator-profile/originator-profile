import { defineExtensionMessaging } from "@webext-core/messaging";

/** ランチャーアイコンのためのメッセージ */
export type LauncherProtocolMap = {
  /**
   * トップレベル文書 → Service Worker: 検証される文書が表示された
   *
   * プリレンダリング中の文書は有効化されたとき、bfcache から復元された文書は
   * 復元されたときに送る。
   */
  documentShown(): void;
};

export const launcherMessenger =
  defineExtensionMessaging<LauncherProtocolMap>();

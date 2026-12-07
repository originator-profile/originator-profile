import { GetDataType } from "@webext-core/messaging";

/**
 * window & targetOrigin 指定可能な defineWindowMessaging()
 * @param namespace 名前空間。同じ名前空間で送ったメッセージだけを受け取る
 */
export function defineWindowMessaging<T extends Record<string, unknown>>(
  namespace?: string,
) {
  function sendMessage<TType extends keyof T>(
    type: TType,
    data: GetDataType<T[TType]>,
    window?: Window | null,
    targetOrigin?: URL["origin"],
  ): void {
    if (targetOrigin) {
      window?.postMessage({ namespace, type, data }, targetOrigin);
    } else {
      window?.postMessage({ namespace, type, data });
    }
  }
  function onMessage<TType extends keyof T>(
    type: TType,
    handler: (event: MessageEvent<GetDataType<T[TType]>>) => void,
  ): () => void {
    function listener(
      event: MessageEvent<{
        namespace?: string;
        type: keyof T;
        data: GetDataType<T[TType]>;
      }>,
    ) {
      if (
        !event.isTrusted ||
        event.data.namespace !== namespace ||
        event.data.type !== type
      )
        return;
      handler(
        new MessageEvent("message", {
          data: event.data.data,
          origin: event.origin,
          lastEventId: event.lastEventId,
          source: event.source,
          ports: [...event.ports],
        }),
      );
    }
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }
  return {
    sendMessage,
    onMessage,
  };
}

/**
 * 実行中の拡張機能のベース URL (`chrome-extension://<id>/` など)
 *
 * content script・拡張機能のページ・Service Worker では拡張機能の API から、
 * オーバーレイの iframe のようにページの文脈で動くスクリプトでは自身の URL から求める。
 * Firefox の runtime.id は URL のホストと一致しないため、URL で揃える。
 *
 * NOTE: document.currentScript はスクリプトの評価中しか参照できない。ページの文脈では
 * モジュールの初期化時に呼ぶこと
 */
export function extensionBaseUrl(): string {
  if (typeof chrome !== "undefined" && chrome.runtime?.id) {
    return chrome.runtime.getURL("");
  }
  const script = document.currentScript;
  if (!(script instanceof HTMLScriptElement) || !script.src) {
    throw new Error("The extension base URL is unavailable in this context");
  }
  return new URL("/", script.src).href;
}

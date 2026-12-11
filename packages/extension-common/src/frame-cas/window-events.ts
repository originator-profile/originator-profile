import type { FrameLocation, FrameResponse } from "../credentials/types";
import { defineWindowMessaging } from "../window-messaging";
import { type FrameCasCoordinate } from "./types";

export type FrameCasWindowProtocolMap = {
  startLocate(message: null): void;
  locating(message: {
    frameCas: FrameCasCoordinate;
    frames: Array<FrameResponse & FrameLocation>;
  }): void;
  located(message: FrameCasCoordinate): void;
};

/**
 * フレームをまたいで CA の位置を受け渡すメッセージ
 *
 * NOTE: window のメッセージは、同じページに入った別の拡張機能の content script にも
 * 届く。拡張機能ごとの名前空間で区別しないと、互いの計測結果を取り違える
 * @param namespace 拡張機能のベース URL (`extensionBaseUrl()`)
 */
export const defineFrameCasWindowMessaging = (namespace: string) =>
  defineWindowMessaging<FrameCasWindowProtocolMap>(namespace);

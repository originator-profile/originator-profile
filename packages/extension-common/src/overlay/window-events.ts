import { listCas } from "../credentials/cas";
import type {
  FramesVerifiedCas,
  SupportedVerifiedCa,
} from "../credentials/types";
import { defineWindowMessaging } from "../window-messaging";

export type CaFilterType = Parameters<typeof listCas>[1];

/** マーカーに添える CA の発行者 */
export type OverlayIssuer = {
  /** OP ID */
  id: string;
  /** 組織名 */
  name: string;
  /** ロゴの URL。照合に一致すれば、その画像の data URL */
  logo?: string;
};

export type OverlayProtocolMap = {
  /** オーバーレイの開始・更新 */
  enter(message: {
    framesCas: FramesVerifiedCas;
    activeCa: SupportedVerifiedCa | null;
    issuers: OverlayIssuer[];
    filterType?: CaFilterType;
  }): void;
  /** マーカーに添える CA の発行者の更新 */
  issuers(message: { issuers: OverlayIssuer[] }): void;
  /** オーバーレイの終了 */
  leave(message: null): void;
  /** オーバーレイ上 CA の選択 */
  select(message: { activeCa: SupportedVerifiedCa }): void;
};

export const overlayWindowMessenger =
  defineWindowMessaging<OverlayProtocolMap>();

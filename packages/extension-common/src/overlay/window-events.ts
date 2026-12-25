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
  /** 照合済みのロゴ (PNG の data: URL)。取得を終えるまでは undefined */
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
  /** 発行者の更新。ロゴの取得と照合を終えたときに送る */
  updateIssuers(message: { issuers: OverlayIssuer[] }): void;
  /** オーバーレイの終了 */
  leave(message: null): void;
  /** オーバーレイ上 CA の選択 */
  select(message: { activeCa: SupportedVerifiedCa }): void;
};

export const overlayWindowMessenger =
  defineWindowMessaging<OverlayProtocolMap>();

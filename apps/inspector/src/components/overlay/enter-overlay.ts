import {
  overlayExtensionMessenger,
  type OverlayProtocolMap,
} from "@originator-profile/extension-common";
import {
  loadLogoData,
  reportImageError,
} from "@originator-profile/extension-common/ui";
import type { Image } from "@originator-profile/model";
import type { VerifiedOps } from "@originator-profile/verify";
import { overlayIssuersOf } from "../../utils/org-name";

type Enter = Omit<Parameters<OverlayProtocolMap["enter"]>[0], "issuers"> & {
  ops: VerifiedOps;
};

/** 最後に始めたオーバーレイ。後から始めたものを古いロゴで上書きしないために使う */
let latest = 0;

/** マーカーを出す CA の発行者のロゴ */
function markerLogosOf({ framesCas, ops }: Enter): Map<string, Image> {
  const issuers = new Set(
    framesCas.flatMap(({ cas }) =>
      cas.map(({ attestation }) => attestation.doc.issuer),
    ),
  );
  const logos = new Map<string, Image>();
  for (const { doc } of ops.flatMap(({ media }) => media ?? [])) {
    const { id, logo } = doc.credentialSubject;
    // NOTE: マーカーと同じく、組織の最初の Web Media Profile を使う
    if (!issuers.delete(id)) continue;
    if (logo) logos.set(id, logo);
  }
  return logos;
}

async function loadLogos(images: Map<string, Image>) {
  const loaded = new Map<string, string>();
  await Promise.all(
    [...images].map(async ([id, image]) => {
      try {
        loaded.set(id, await loadLogoData(image));
      } catch {
        reportImageError(image.id);
      }
    }),
  );
  return loaded;
}

/**
 * オーバーレイを始める、または更新する
 *
 * オーバーレイはページの文脈で動くため、ロゴの取得と照合は拡張機能のページで済ませる。
 * マーカーの表示を待たせないよう、ロゴは後から送る。
 */
export async function enterOverlay(enter: Enter, tabId: number) {
  const generation = ++latest;
  const { ops, ...message } = enter;
  void overlayExtensionMessenger.sendMessage(
    "enter",
    { ...message, issuers: overlayIssuersOf(ops) },
    tabId,
  );
  const logos = await loadLogos(markerLogosOf(enter));
  if (logos.size === 0 || generation !== latest) return;
  void overlayExtensionMessenger.sendMessage(
    "updateIssuers",
    { issuers: overlayIssuersOf(ops, logos) },
    tabId,
  );
}

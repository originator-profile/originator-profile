import {
  overlayExtensionMessenger,
  type OverlayIssuer,
  type SupportedVerifiedCas,
} from "@originator-profile/extension-common";
import {
  imageKeyOf,
  loadOverlayImage,
} from "@originator-profile/extension-common/ui";
import type { Image } from "@originator-profile/model";
import type { VerifiedOps } from "@originator-profile/verify";
import { useEffect, useEffectEvent, useState } from "react";
import { overlayIssuersOf } from "../../utils/org-name";

/** CA の発行者のロゴ。同じ画像は 1 つにまとめる */
const logosOf = (ops: VerifiedOps, cas: SupportedVerifiedCas): Image[] => {
  const issuers = new Set(cas.map(({ attestation }) => attestation.doc.issuer));
  const logos = ops
    .flatMap(
      ({ media }) => media?.map(({ doc }) => doc.credentialSubject) ?? [],
    )
    .flatMap(({ id, logo }) =>
      logo && issuers.has(id) ? [[imageKeyOf(logo), logo] as const] : [],
    );
  return [...new Map(logos).values()];
};

/**
 * マーカーに添える CA の発行者を得る
 *
 * ロゴは後から届くため、届くたびに表示中のオーバーレイへ送る
 * @param ops 検証済みの発信者
 * @param cas オーバーレイに示す CA
 * @param tabId タブID
 */
export function useOverlayIssuers(
  ops: VerifiedOps,
  cas: SupportedVerifiedCas,
  tabId: number,
): OverlayIssuer[] {
  const [logoUrls, setLogoUrls] = useState<
    ReadonlyMap<string, string | undefined>
  >(new Map());
  // NOTE: 検証の状態が変わるたびに ops は作り直される。同じロゴは取得し直さない
  const logos = JSON.stringify(logosOf(ops, cas));
  useEffect(() => {
    let current = true;
    for (const logo of JSON.parse(logos) as Image[]) {
      void loadOverlayImage(logo).then((url) => {
        if (!current) return;
        setLogoUrls((urls) => new Map(urls).set(imageKeyOf(logo), url));
      });
    }
    return () => {
      current = false;
    };
  }, [logos]);

  const issuers = overlayIssuersOf(ops, logoUrls);
  const sendIssuers = useEffectEvent(() => {
    void overlayExtensionMessenger.sendMessage("issuers", { issuers }, tabId);
  });
  useEffect(() => {
    if (logoUrls.size > 0) sendIssuers();
  }, [logoUrls]);
  return issuers;
}

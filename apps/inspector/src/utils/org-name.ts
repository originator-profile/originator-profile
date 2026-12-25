import type { OverlayIssuer } from "@originator-profile/extension-common";
import {
  imageKeyOf,
  pendingImageUrl,
} from "@originator-profile/extension-common/ui";
import { orgNameOf } from "@originator-profile/extension-common/utils/org-name";
import type { WebMediaProfile } from "@originator-profile/model";
import type { VerifiedOps } from "@originator-profile/verify";

type VerifiedOp = VerifiedOps[number];

const annotationsOf = (op: VerifiedOp | undefined) =>
  op?.annotations?.map((a) => a.doc);

/**
 * 発信者の組織名を得る
 * @param op 検証済みの発信者
 * @param wmp その発信者から選んだ Web Media Profile
 */
export function opOrgNameOf(
  op: VerifiedOp | undefined,
  wmp: WebMediaProfile,
): string;
export function opOrgNameOf(
  op: VerifiedOp | undefined,
  wmp: WebMediaProfile | undefined,
): string | undefined;
export function opOrgNameOf(
  op: VerifiedOp | undefined,
  wmp: WebMediaProfile | undefined,
): string | undefined {
  return wmp && orgNameOf(wmp, annotationsOf(op));
}

/**
 * マーカーに添える CA の発行者を得る
 * @param ops 検証済みの発信者
 * @param logoUrls ロゴの、表示する URL。キーは {@link imageKeyOf}
 */
export const overlayIssuersOf = (
  ops: VerifiedOps,
  logoUrls: ReadonlyMap<string, string | undefined> = new Map(),
): OverlayIssuer[] =>
  ops.flatMap(
    (op) =>
      op.media?.map(({ doc }) => {
        const { id, logo } = doc.credentialSubject;
        const key = logo && imageKeyOf(logo);
        return {
          id,
          name: orgNameOf(doc, annotationsOf(op)),
          logo:
            key && (logoUrls.has(key) ? logoUrls.get(key) : pendingImageUrl),
        };
      }) ?? [],
  );

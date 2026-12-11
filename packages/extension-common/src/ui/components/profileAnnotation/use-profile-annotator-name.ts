import { selectByLocale } from "@originator-profile/core";
import type { VerifiedOps } from "@originator-profile/verify";
import { useMemo } from "react";
import { orgNameOf } from "../../../utils/org-name";

/**
 * Profile Annotation の発行者の組織名を得る
 * @param ops 検証済みの発信者
 * @param profileAnnotatorOpId Profile Annotation の発行者の OP ID
 */
export function useProfileAnnotatorName(
  ops: VerifiedOps,
  profileAnnotatorOpId: string,
): string | undefined {
  return useMemo(() => {
    const op = ops.find((op) =>
      op.media?.some(
        (m) => m.doc.credentialSubject.id === profileAnnotatorOpId,
      ),
    );
    const wmp = op?.media && selectByLocale(op.media.map((m) => m.doc));
    return (
      wmp &&
      orgNameOf(
        wmp,
        op.annotations?.map((a) => a.doc),
      )
    );
  }, [ops, profileAnnotatorOpId]);
}

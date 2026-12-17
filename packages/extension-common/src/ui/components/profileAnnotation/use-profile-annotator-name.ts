import { selectByLocale } from "@originator-profile/core";
import { useMemo } from "react";
import type { VerifiedOpsWithSource } from "../../../credentials/types";
import { profileAnnotatorNameOf } from "../../../utils/org-name";

/**
 * Profile Annotation の発行者の組織名を得る
 * @param ops 取得経路付きの検証済みの発信者。レジストリの発信者を含む
 * @param profileAnnotatorOpId Profile Annotation の発行者の OP ID
 */
export function useProfileAnnotatorName(
  ops: VerifiedOpsWithSource,
  profileAnnotatorOpId: string,
): string | undefined {
  return useMemo(() => {
    const op = ops.find((op) =>
      op.media?.some(
        (m) => m.doc.credentialSubject.id === profileAnnotatorOpId,
      ),
    );
    const wmp = op?.media && selectByLocale(op.media.map((m) => m.doc));
    const registry = ops
      .filter(({ source }) => source.kind === "registry")
      .map(({ core }) => core.doc.credentialSubject.id);
    return (
      wmp &&
      profileAnnotatorNameOf(
        wmp,
        op.annotations?.map((a) => a.doc),
        registry,
      )
    );
  }, [ops, profileAnnotatorOpId]);
}

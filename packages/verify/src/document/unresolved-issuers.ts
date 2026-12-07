import { decodeOps } from "../originator-profile-set/decode-ops";
import { OpsInvalid } from "../originator-profile-set/errors";
import {
  issuersOf,
  opsClosureOf,
} from "../originator-profile-set/verify-ops-at";
import { caIssuersOf } from "./ca-issuers";
import type { SharedOriginators, VerificationTarget } from "./verify-document";

/**
 * 文書の検証に必要な発行者のうち、共有の発信者にも文書の OPS にもないもの
 *
 * 必要な発行者は、CA の発行者と、文書の OPS のうちそこからたどれる PA・WMP の
 * 発行者。これがあれば、提示対象を絞り込んだ検証では Site Profile の発信者から
 * 探す ({@link verifyDocument} の `presentation.siteProfile`)。
 * @param target 検証対象の文書の OPS と CAS
 * @param shared 検証済みの共有の発信者
 * @returns OP ID。文書の OPS を復号できなければ、文書の検証が失敗するため空
 */
export function unresolvedIssuersOf(
  target: Pick<VerificationTarget, "ops" | "cas">,
  shared: SharedOriginators,
): string[] {
  const decoded = decodeOps(target.ops);
  if (decoded instanceof OpsInvalid) return [];
  const caIssuers = caIssuersOf(target.cas);
  const needed = new Set([
    ...caIssuers,
    ...opsClosureOf(decoded, caIssuers).flatMap((index) =>
      issuersOf(decoded[index]),
    ),
  ]);
  const known = new Set([
    ...[shared.registry, shared.site].flatMap(
      (result) =>
        result?.outcome?.originators.flatMap(({ core }) =>
          core ? [core.credentialSubject.id] : [],
        ) ?? [],
    ),
    ...decoded.map(({ core }) => core.doc.credentialSubject.id),
  ]);
  return [...needed].filter((id) => !known.has(id));
}

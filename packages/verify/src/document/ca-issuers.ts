import type {
  ContentAttestation,
  ContentAttestationSet,
} from "@originator-profile/model";
import { JwtVcDecoder } from "@originator-profile/securing-mechanism";
import { normalizeCasItem } from "../content-attestation-set/normalize-cas-item";

/**
 * Content Attestation Set の発行者の OP ID
 *
 * 署名を検証せずに復号して得る。復号できない CA は除く。
 * @returns 重複のない OP ID
 */
export function caIssuersOf(cas: ContentAttestationSet): string[] {
  const decodeCa = JwtVcDecoder<ContentAttestation>();
  const issuers = cas.flatMap((ca) => {
    const decoded = decodeCa(normalizeCasItem(ca).attestation);
    return decoded instanceof Error ? [] : [decoded.doc.issuer];
  });
  return [...new Set(issuers)];
}

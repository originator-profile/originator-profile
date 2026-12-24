import type {
  RawImage,
  UnsignedContentAttestation,
} from "@originator-profile/model";
import { ContentAttestation } from "@originator-profile/opvc";
import {
  isCaClient,
  resolveLocalContent,
  resolveSigner,
} from "./resolve-content";
import type { SigningContext } from "./types";

export type CasOutput = string | { attestation: string; main: true };

const DOM_TARGET_TYPES = new Set([
  "HtmlTargetIntegrity",
  "TextTargetIntegrity",
  "VisibleTextTargetIntegrity",
]);

export async function signCas(
  entries: Array<UnsignedContentAttestation & { main?: boolean }>,
  ctx: SigningContext,
  baseDir: string,
  html?: string,
): Promise<CasOutput[]> {
  const htmlDataUrl = html
    ? `data:text/html,${encodeURIComponent(html)}`
    : undefined;

  return await Promise.all(
    entries.map(async (entry) => {
      const { main, ...uca } = structuredClone(entry);

      resolveLocalContent(
        uca.credentialSubject.image as RawImage | undefined,
        baseDir,
      );
      for (const target of uca.target) {
        resolveLocalContent(target, baseDir);

        if (
          htmlDataUrl &&
          DOM_TARGET_TYPES.has(target.type) &&
          !target.integrity &&
          !target.content
        ) {
          target.content = htmlDataUrl;
        }
      }

      const signer = resolveSigner(ctx.issuers, uca.issuer);
      const timing = { issuedAt: ctx.issuedAt, expiredAt: ctx.expiredAt };
      const jwt = isCaClient(signer)
        ? await signer.sign(uca, timing)
        : await ContentAttestation.sign(uca, signer, timing);

      return main ? { attestation: jwt, main: true as const } : jwt;
    }),
  );
}

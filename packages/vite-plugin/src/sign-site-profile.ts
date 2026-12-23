import {
  OriginatorProfile,
  UnsignedWebsiteProfile,
  type RawImage,
} from "@originator-profile/model";
import { WebsiteProfile } from "@originator-profile/opvc";
import { z } from "zod";
import {
  isCaClient,
  resolveLocalContent,
  resolveSigner,
} from "./resolve-content";
import type { SigningContext } from "./types";

export const SiteProfileInput = z.object({
  originators: z
    .array(OriginatorProfile)
    .min(1, "originators must not be empty"),
  sites: z
    .array(z.union([z.string().startsWith("eyJ"), UnsignedWebsiteProfile]))
    .min(1, "sites must not be empty"),
});

export type SiteProfileInput = z.infer<typeof SiteProfileInput>;

export interface SiteProfileOutput {
  originators: SiteProfileInput["originators"];
  sites: string[];
}

export async function signSiteProfile(
  input: SiteProfileInput,
  ctx: SigningContext,
  baseDir: string,
): Promise<SiteProfileOutput> {
  const signedSites = await Promise.all(
    input.sites.map(async (originalUwsp) => {
      // 署名済みの WSP はそのまま使う
      if (typeof originalUwsp === "string") return originalUwsp;

      const uwsp = structuredClone(originalUwsp);
      resolveLocalContent(
        uwsp.credentialSubject.image as RawImage | undefined,
        baseDir,
      );
      const signer = resolveSigner(ctx.issuers, uwsp.issuer);
      if (isCaClient(signer)) {
        throw new Error(
          `WSP of "${uwsp.issuer}" cannot be signed on the CA server. ` +
            "Put the signed WSP (JWT) in `sites` instead.",
        );
      }

      return await WebsiteProfile.sign(uwsp, signer, {
        issuedAt: ctx.issuedAt,
        expiredAt: ctx.expiredAt,
      });
    }),
  );

  return {
    originators: input.originators,
    sites: signedSites,
  };
}

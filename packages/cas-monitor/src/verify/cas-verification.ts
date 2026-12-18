import { ContentAttestationSet } from "@originator-profile/model";
import {
  VerifiedOps,
  pointer,
  verifyCas,
  verifyIntegrity,
  type Logger,
} from "@originator-profile/verify";
import { UrlInvalid } from "../errors.js";
import { transformEndpoint } from "../fetch/fetch-html.js";

export async function runCasVerification(
  cas: ContentAttestationSet,
  ops: VerifiedOps,
  url: string,
  doc: Document,
  logger?: Logger,
) {
  if (!URL.canParse(url)) return new UrlInvalid(url);
  const verifiedCas = await verifyCas(
    cas,
    ops,
    transformEndpoint(url),
    (content) =>
      verifyIntegrity(
        content,
        doc,
        (resource: string | URL | RequestInfo, options?: RequestInit) => {
          const request = new Request(resource);
          return fetch(request.url, options);
        },
      ),
    undefined,
    logger,
    pointer(),
  );

  return verifiedCas;
}

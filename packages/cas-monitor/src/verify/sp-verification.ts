import { SiteProfile } from "@originator-profile/model";
import {
  SpVerifier,
  getTupledKeys,
  type Logger,
} from "@originator-profile/verify";
import { UrlInvalid } from "../errors.js";
import { transformEndpoint } from "../fetch/fetch-html.js";
import { CoreProfileIssuersDebugResult } from "../types.js";

export async function runSpVerification(
  sp: SiteProfile,
  coreProfileIssuers: CoreProfileIssuersDebugResult,
  url: string,
  logger?: Logger,
) {
  if (!URL.canParse(url)) return new UrlInvalid(url);
  const websiteOrigin = new URL(transformEndpoint(url)).origin;
  const [issuer, keys] = getTupledKeys(coreProfileIssuers.decoded);
  const spVerifier = SpVerifier(
    { ...sp, originators: [...coreProfileIssuers.ops, ...sp.originators] },
    keys,
    issuer,
    websiteOrigin,
    { logger },
  );
  return await spVerifier();
}

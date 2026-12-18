import { OriginatorProfileSet } from "@originator-profile/model";
import {
  OpsVerifier,
  getTupledKeys,
  type Logger,
} from "@originator-profile/verify";
import { CoreProfileIssuersDebugResult } from "../types.js";

export async function runOpsVerification(
  ops: OriginatorProfileSet,
  coreProfileIssuers: CoreProfileIssuersDebugResult,
  logger?: Logger,
) {
  const [issuer, keys] = getTupledKeys(coreProfileIssuers.decoded);
  const opsVerifier = OpsVerifier(
    [...coreProfileIssuers.ops, ...ops],
    keys,
    issuer,
    { logger },
  );
  return await opsVerifier();
}

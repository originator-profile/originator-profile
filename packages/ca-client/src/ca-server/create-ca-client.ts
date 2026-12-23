import type { UnsignedContentAttestation } from "@originator-profile/model";
import { createTokenManager } from "../auth/index.ts";
import type { TimingOptions } from "./dates.ts";
import { reSign } from "./re-sign.ts";
import {
  serverSignOptions,
  signByServer,
  type CaServerSign,
} from "./sign-by-server.ts";

export type CaClientConfig = {
  /** CA server endpoint URL */
  endpoint: string;
  /** Issuer ID (e.g. `dns:example.com`) */
  issuer: string;
  /** CCSP auth config (Base64, optional `CCSP:` prefix) */
  ccspConfig: string;
  /** Seconds before token expiry to refresh (default 300) */
  tokenBufferSeconds?: number;
};

export type CaClient = {
  config: CaClientConfig;
  /** Sign an unsigned CA on the CA server (valid for one year from now by default) */
  sign: (
    uca: UnsignedContentAttestation,
    timing?: TimingOptions,
  ) => Promise<string>;
  /**
   * Re-sign an existing CAS JWT payload.
   * @param source - Context for error messages (e.g. CAS file path)
   */
  reSign: (
    jwtPayload: Record<string, unknown>,
    source: string,
  ) => Promise<string>;
};

export const createCaClient = (
  config: CaClientConfig,
  options?: { sign?: CaServerSign },
): CaClient => {
  const tokenManager = createTokenManager(
    config.ccspConfig,
    config.tokenBufferSeconds,
  );
  const signOptions = {
    ...serverSignOptions(config.endpoint, tokenManager),
    ...(options?.sign ? { sign: options.sign } : {}),
  };

  return {
    config,
    sign: (uca, timing) => signByServer(uca, { ...signOptions, ...timing }),
    reSign: (jwtPayload, source) =>
      reSign(jwtPayload, {
        source,
        issuer: config.issuer,
        ...signOptions,
      }),
  };
};

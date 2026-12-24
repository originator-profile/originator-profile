import type { CaClient } from "@originator-profile/ca-client";
import { Jwk, OpId } from "@originator-profile/model";
import ms from "ms";
import { z } from "zod";

const ExpiresIn = z.string().refine(
  (v) => {
    try {
      return (
        typeof (ms(v as Parameters<typeof ms>[0]) as number | undefined) ===
        "number"
      );
    } catch {
      return false;
    }
  },
  {
    message:
      'Invalid duration. See https://github.com/vercel/ms for accepted formats (e.g., "1y", "30d", "12h").',
  },
);

const SigningKey = z.union([z.string(), Jwk]);

/** CA サーバーで署名するときの接続設定 */
export const CaServerConfig = z.strictObject({
  endpoint: z.url(),
  ccspConfig: z.string().min(1, "ccspConfig must not be empty"),
});

export type CaServerConfig = z.infer<typeof CaServerConfig>;

export const OriginatorProfileOptions = z.object({
  issuers: z
    .record(OpId, z.union([SigningKey, CaServerConfig]))
    .refine((v) => Object.keys(v).length > 0, {
      message: "At least one issuer is required",
    }),
  expiresIn: ExpiresIn.optional(),
  wsp: z
    .object({
      input: z.string().optional(),
    })
    .optional(),
});

export type OriginatorProfileOptions = z.infer<typeof OriginatorProfileOptions>;

/** 署名の手段 (手元の署名鍵、または CA サーバー) */
export type Signer = Jwk | CaClient;

export interface SigningContext {
  issuers: Record<string, Signer>;
  issuedAt: Date;
  expiredAt: Date;
}

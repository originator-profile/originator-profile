#!/usr/bin/env node

/**
 * 公開ディレクトリから Core Profile 発行者の最新の OP を取得し、拡張機能に同梱する
 * `REGISTRY_OPS` を組み立てる。
 *
 * - 環境変数 `REGISTRY_OPS` があれば、同じ発行者の OP だけを差し替え、ほかの OP は残す
 * - 取得した OP は、{@link TRUSTED_THUMBPRINT} の鍵による署名を確かめてから使う
 * - 期限が近い OP が 1 件でもあれば警告または失敗にする
 *   (同梱した OP が 1 件でも切れると、拡張機能の検証がすべて失敗するため)
 *
 * Usage:
 *   node scripts/fetch-registry-ops.ts                   # REGISTRY_OPS を標準出力に書き出す
 *   node scripts/fetch-registry-ops.ts --write <envfile> # dotenv ファイルの REGISTRY_OPS を更新する
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs, parseEnv } from "node:util";

const ISSUER = "dns:originator-profile.org";
const DIRECTORY_URL = `https://directory.originator-profile.org/ops/${ISSUER}`;
/**
 * 信頼する Core Profile 検証鍵の JWK Thumbprint (RFC 7638)。
 * 鍵が替わったときは、発行者に確かめてから書き換える。
 */
const TRUSTED_THUMBPRINT = "5-8hFyrMRsrT0r32yykpnSVpDgv_gCHFo6QbaJMk0gA";
/** 残り日数がこれを下回ったら警告する */
const WARN_DAYS = 90;
/** 残り日数がこれを下回ったら失敗にする */
const ERROR_DAYS = 30;

type Op = { core: string; annotations?: string[]; media?: string | string[] };
type EcJwk = { kty: string; crv: string; x: string; y: string };
type Payload = {
  iss: string;
  sub: string;
  type: string[];
  exp: number;
  credentialSubject: { jwks?: { keys: EcJwk[] } };
};

function decode(jwt: string): Payload {
  return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
}

function thumbprint({ crv, kty, x, y }: EcJwk): string {
  return createHash("sha256")
    .update(JSON.stringify({ crv, kty, x, y }))
    .digest("base64url");
}

function verifySignature(jwt: string, jwk: EcJwk): boolean {
  const [header, payload, signature] = jwt.split(".");
  return verify(
    "sha256",
    Buffer.from(`${header}.${payload}`),
    {
      key: createPublicKey({ key: jwk, format: "jwk" }),
      dsaEncoding: "ieee-p1363",
    },
    Buffer.from(signature, "base64url"),
  );
}

function vcs(op: Op): string[] {
  return [op.core, ...(op.annotations ?? []), ...[op.media ?? []].flat()];
}

function daysLeft(op: Op): number {
  const exp = Math.min(...vcs(op).map((jwt) => decode(jwt).exp));
  // NOTE: NaN のままだと期限の判定がすべて false になり、確認をすり抜ける
  if (!Number.isFinite(exp)) {
    throw new Error(`${decode(op.core).sub} の証明の有効期限を読み取れません`);
  }
  return Math.floor((exp * 1000 - Date.now()) / (24 * 60 * 60 * 1000));
}

async function fetchIssuerOp(): Promise<Op> {
  const res = await fetch(DIRECTORY_URL, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${DIRECTORY_URL}: HTTP ${res.status}`);
  const ops = (await res.json()) as Op[];

  const candidates = ops
    .filter(({ core, media }) => {
      const { iss, sub } = decode(core);
      return iss === ISSUER && sub === ISSUER && [media ?? []].flat().length;
    })
    // NOTE: annotations の発行者は同梱しないため、core と media だけを使う
    .map(({ core, media }): Op => ({ core, media }))
    .sort((a, b) => daysLeft(b) - daysLeft(a));
  const op = candidates[0];
  if (!op) throw new Error(`${DIRECTORY_URL}: ${ISSUER} の OP がありません`);

  const jwk = decode(op.core).credentialSubject.jwks?.keys.find(
    (key) => thumbprint(key) === TRUSTED_THUMBPRINT,
  );
  if (!jwk || !vcs(op).every((jwt) => verifySignature(jwt, jwk))) {
    throw new Error(
      `${DIRECTORY_URL}: 信頼する鍵 ${TRUSTED_THUMBPRINT} で署名を検証できません`,
    );
  }
  const isExpected = (jwt: string, type: string) => {
    const vc = decode(jwt);
    return vc.iss === ISSUER && vc.sub === ISSUER && vc.type.includes(type);
  };
  if (
    !isExpected(op.core, "CoreProfile") ||
    ![op.media ?? []].flat().every((jwt) => isExpected(jwt, "WebMediaProfile"))
  ) {
    throw new Error(`${DIRECTORY_URL}: ${ISSUER} の CP と WMP ではありません`);
  }
  return op;
}

function checkExpiry(op: Op): void {
  const days = daysLeft(op);
  const message = `${decode(op.core).sub} の証明は残り ${days} 日で切れます`;
  if (days < ERROR_DAYS) throw new Error(message);
  if (days < WARN_DAYS) {
    console.error(`${process.env.CI ? "::warning::" : ""}${message}`);
  }
}

const { values } = parseArgs({ options: { write: { type: "string" } } });
const source = values.write ? readFileSync(values.write, "utf8") : undefined;
const env = source === undefined ? process.env : parseEnv(source);

const current = JSON.parse(env.REGISTRY_OPS || "[]") as Op[];
const issuerOp = await fetchIssuerOp();
const isIssuer = (op: Op) => decode(op.core).sub === ISSUER;
const registryOps = current.some(isIssuer)
  ? current.map((op) => (isIssuer(op) ? issuerOp : op))
  : [...current, issuerOp];
registryOps.forEach(checkExpiry);

const json = JSON.stringify(registryOps);
if (values.write && source !== undefined) {
  writeFileSync(
    values.write,
    source.replace(/^REGISTRY_OPS=.*$/m, () => `REGISTRY_OPS='${json}'`),
  );
} else {
  console.log(json);
}

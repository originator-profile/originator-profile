import { LocalKeys, type Keys } from "@originator-profile/cryptography";
import { CoreProfile, Jwks } from "@originator-profile/model";
import { decodeJwt } from "jose";
import { DecodedOps } from "../originator-profile-set";

type OpId = string;

/**
 * OPS から鍵を取得する
 * @param ops Core Profile を持つ OP の集合 (復号した OPS、または検証済みの OP)
 * @returns OP ID, JWKS の連想配列
 */
export function getMappedKeys(
  ops: { core: { doc: CoreProfile } }[],
): Record<OpId, Jwks> {
  const groupedOps = Object.groupBy(
    ops,
    (op) => op.core.doc.credentialSubject.id,
  );
  const keyMap: Record<OpId, Jwks> = {};
  for (const [opId, ops] of Object.entries(groupedOps)) {
    if (!ops) continue;
    const kidSet = new Set<string>();
    const keys = ops
      .flatMap((op) => op.core.doc.credentialSubject.jwks.keys)
      .filter(({ kid }) => !kidSet.has(kid) && kidSet.add(kid));
    keyMap[opId] = { keys };
  }
  return keyMap;
}

export type MappedKeys = ReturnType<typeof getMappedKeys>;

/**
 * 発行者ごとに鍵束を使い分ける検証鍵の作成
 *
 * JWT の iss が示す発行者の鍵束からだけ鍵を選ぶ。鍵を選んだ後に同じ JWT の署名を
 * 検証するため、未検証の iss を参照してよい。
 */
function IssuerKeys(keyMap: MappedKeys): Keys {
  const keysOf = new Map(
    Object.entries(keyMap).map(([opId, jwks]) => [opId, LocalKeys(jwks)]),
  );
  const noKeys = LocalKeys({ keys: [] });
  return async (protectedHeader, token) => {
    if (typeof token?.payload !== "string") {
      return noKeys(protectedHeader, token);
    }
    const { iss = "" } = decodeJwt(
      `${token.protected}.${token.payload}.${token.signature}`,
    );
    const keys = keysOf.get(iss) ?? noKeys;
    return keys(protectedHeader, token);
  };
}

/**
 * OPS から鍵を取得する
 * @returns OP ID, Keys のタプル
 * @remarks
 *
 * Keys は JWT の iss が示す発行者の鍵だけを検証に用います。
 * ある発行者の鍵で、別の発行者を名乗る JWT は検証できません。
 */
export function getTupledKeys(ops: DecodedOps): [opId: OpId | OpId[], Keys] {
  const keyMap = getMappedKeys(ops);
  const opId = Object.keys(keyMap);
  return [opId.length === 1 ? opId[0] : opId, IssuerKeys(keyMap)];
}

export type TupledKeys = ReturnType<typeof getTupledKeys>;

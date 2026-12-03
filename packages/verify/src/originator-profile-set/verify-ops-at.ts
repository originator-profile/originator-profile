import { Keys } from "@originator-profile/cryptography";
import { CoreProfile } from "@originator-profile/model";
import {
  JwtVcVerifier,
  type VcValidatorFactory,
} from "@originator-profile/securing-mechanism";
import { getMappedKeys } from "../keys";
import type { Logger } from "../logger";
import { coreProfilesOf, type OriginatorPayload } from "../result/convert";
import { pointer } from "../result/pointer";
import { verifyAnnotations } from "./annotations";
import { OpsVerifyFailed, OpVerifyFailed } from "./errors";
import { verifyMedia } from "./media";
import type {
  DecodedOp,
  DecodedOps,
  OpVerificationResult,
  VerifiedOp,
  VerifiedOps,
} from "./types";

type CredentialMetadata = {
  doc: {
    issuer: string;
    credentialSubject: {
      id: string;
    };
  };
};
/** 詳細なエラーメッセージを生成する関数 */
function generateErrorDetails<T extends CredentialMetadata>(
  items: (T | Error)[] | undefined,
  opIndex: number,
  prefix: string,
  sources: T[] | undefined,
): string[] {
  if (!items) return [];

  return items
    .map((item, index) => {
      if (!(item instanceof Error)) return null;

      const src = sources?.[index];
      const info = src
        ? ` issuer: ${src.doc.issuer}, subject: ${src.doc.credentialSubject.id}`
        : "";

      return `OP[${opIndex}].${prefix}[${index}]${info}`;
    })
    .filter((d): d is string => d !== null);
}

/**
 * 復号済みの Originator Profile のうち、指定した要素を検証する
 * @param decoded 復号済み Originator Profile Set
 * @param indices 検証する要素のインデックス
 * @param keys Core Profile の発行者の検証鍵
 * @param issuer Core Profile の発行者
 * @param options バリデーター・ロガー・検証済みの共有の OP・位置の基点
 * @returns `indices` と同じ順序の検証結果
 */
export async function verifyOpsAt(
  decoded: DecodedOps,
  indices: number[],
  keys: Keys,
  issuer: string | string[],
  options: {
    validator?: VcValidatorFactory;
    logger: Logger;
    trusted: OriginatorPayload[];
    /** 結果の位置を指す JSONPath の基点のプロパティ (デフォルト: `originators`) */
    base?: string;
  },
): Promise<OpVerificationResult[]> {
  const { validator, logger, trusted, base = "originators" } = options;
  const verifyCp = JwtVcVerifier<CoreProfile>(
    keys,
    issuer,
    validator?.(CoreProfile),
  );
  const cores = await Promise.all(
    indices.map((opIndex) => verifyCp(decoded[opIndex].core.source)),
  );
  // NOTE: PA・WMP の検証鍵は、検証済みの CP からのみ取得する。他者の OP ID に
  // 自分の鍵を載せた未検証の CP を混ぜると、その鍵で署名した PA が他者のものとして通る
  const paOrWmpIssuerKeys = getMappedKeys([
    ...coreProfilesOf(trusted),
    ...cores.flatMap((core) => (core instanceof Error ? [] : [{ core }])),
  ]);
  return await Promise.all(
    indices.map(async (opIndex, position): Promise<OpVerificationResult> => {
      const op = decoded[opIndex];
      const at = pointer(base, opIndex);
      const core = cores[position];
      const annotations = await verifyAnnotations(
        paOrWmpIssuerKeys,
        op.annotations,
        { validator, logger, at },
      );
      const media = await verifyMedia(paOrWmpIssuerKeys, op.media, {
        validator,
        logger,
        at,
      });
      const resultOp = { core, annotations, media };

      if (core instanceof Error) {
        return new OpVerifyFailed(
          `Core Profile verify failed (OP[${opIndex}])`,
          resultOp,
        );
      }
      if (
        annotations &&
        annotations.some((annotation) => annotation instanceof Error)
      ) {
        const details = generateErrorDetails(
          annotations,
          opIndex,
          "PA",
          op.annotations,
        );
        return new OpVerifyFailed(
          `Profile Annotation verify failed (${details.join(", ")})`,
          resultOp,
        );
      }
      if (media && media.some((m) => m instanceof Error)) {
        const details = generateErrorDetails(media, opIndex, "WMP", op.media);
        return new OpVerifyFailed(
          `Web Media Profile verify failed (${details.join(", ")})`,
          resultOp,
        );
      }
      return resultOp as VerifiedOp;
    }),
  );
}

/** 検証済み OPS か否か */
export const isVerifiedOps = (
  ops: OpVerificationResult[],
): ops is VerifiedOps => ops.every((op) => !(op instanceof OpVerifyFailed));

/**
 * 検証に失敗した要素を示す OPS の検証失敗
 * @param results {@link verifyOpsAt} の検証結果
 * @param indices 検証した要素のインデックス
 */
export function opsVerifyFailedOf(
  results: OpVerificationResult[],
  indices: number[],
): OpsVerifyFailed {
  const failed = indices.filter(
    (_, position) => results[position] instanceof OpVerifyFailed,
  );
  const message =
    failed.length > 0
      ? `Originator Profile Set verify failed (${failed.map((i) => `OP[${i}]`).join(", ")})`
      : "Originator Profile Set verify failed";
  return new OpsVerifyFailed(message, results);
}

/** OP が含む PA・WMP の発行者 */
export const issuersOf = (op: DecodedOp): string[] =>
  [...(op.annotations ?? []), ...(op.media ?? [])].map((vc) => vc.doc.issuer);

/**
 * 起点の OP ID から、検証に必要な Originator Profile の範囲を得る
 *
 * 起点の OP ID のすべての要素から始め、その PA・WMP の発行者を推移的にたどる。
 * 入力に要素のない発行者でたどるのを止める。その発行者の検証鍵は、検証済みの
 * 共有の OP から得るか、得られなければ CoreProfileNotFound になる。
 * @param decoded 復号済み Originator Profile Set
 * @param seeds 起点の OP ID
 * @returns 範囲内の要素のインデックス (昇順)
 */
export function opsClosureOf(
  decoded: DecodedOps,
  seeds: Iterable<string>,
): number[] {
  const entries = Map.groupBy(
    decoded.entries(),
    ([, op]) => op.core.doc.credentialSubject.id,
  );
  const visited = new Set<string>();
  const pending = [...seeds];
  const indices: number[] = [];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (visited.has(id)) continue;
    visited.add(id);
    for (const [index, op] of entries.get(id) ?? []) {
      indices.push(index);
      pending.push(...issuersOf(op));
    }
  }
  return indices.sort((a, b) => a - b);
}

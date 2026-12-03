import { Keys } from "@originator-profile/cryptography";
import { CoreProfile, OriginatorProfileSet } from "@originator-profile/model";
import {
  JwtVcVerifier,
  type VcValidatorFactory,
} from "@originator-profile/securing-mechanism";
import { getMappedKeys } from "../keys";
import type { Logger } from "../logger";
import { coreProfilesOf, type OriginatorPayload } from "../result/convert";
import { pointer } from "../result/pointer";
import { verifyAnnotations } from "./annotations";
import { decodeOps } from "./decode-ops";
import { OpsInvalid, OpsVerifyFailed, OpVerifyFailed } from "./errors";
import { verifyAnnotationIssuerAccreditation } from "./issuer-accreditation";
import { verifyMedia } from "./media";
import type {
  OpsVerificationResult,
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

/** 検証済み OPS か否か */
const isVerifiedOps = (ops: OpVerificationResult[]): ops is VerifiedOps =>
  ops.every((op) => !(op instanceof OpVerifyFailed));

/**
 * Originator Profile Set の検証者の作成
 * @param ops Originator Profile Set
 * @param keys Core Profile の発行者の検証鍵
 * @param issuer Core Profile の発行者
 * @param options バリデーターとロガー
 * @returns 検証者
 *
 * @remarks
 * 生成された検証者(`verify()`)が `VerifiedOps` を返す場合、その配列は `ops` と同じ順序・同じ件数になる契約とする。
 * 内部では `Promise.all(ops.map(...))` により検証しており、要素のフィルタ・
 * 並び替え・重複排除は行わない。この契約は呼び出し側(例: inspector の
 * `verifyOps`)がインデックスで入力と結果を対応付ける際の前提になっているため、
 * 将来実装を変更する場合はこの契約を維持するか、呼び出し側にも影響がある点に
 * 注意すること。
 */
export function OpsVerifier(
  ops: OriginatorProfileSet,
  keys: Keys,
  issuer: string | string[],
  options: {
    /** バリデーター */
    validator?: VcValidatorFactory;
    /** ロガー (デフォルト: `console`) */
    logger?: Logger;
    /**
     * 検証済みの共有の OP (レジストリ、Web サイトの発信者など)
     *
     * 検証し直さずに、PA・WMP の検証鍵と PA Issuer 認定証の引き先に加える。
     * 結果と問題の位置は `ops` の中を指し、`trusted` を含まない。
     */
    trusted?: OriginatorPayload[];
  } = {},
) {
  const { validator, logger = console, trusted = [] } = options;
  const decoded = decodeOps(ops);
  const verifyCp = JwtVcVerifier<CoreProfile>(
    keys,
    issuer,
    validator?.(CoreProfile),
  );

  /**
   * Originator Profile Set の検証
   * @returns 検証結果
   */
  async function verify(): Promise<OpsVerificationResult> {
    if (decoded instanceof OpsInvalid) {
      return decoded;
    }
    const cores = await Promise.all(
      decoded.map((op) => verifyCp(op.core.source)),
    );
    // NOTE: PA・WMP の検証鍵は、検証済みの CP からのみ取得する。未検証の CP を
    // 混ぜると、他者の OP ID と自分の鍵をもつ CP で、その鍵で署名した PA が通りうる
    const paOrWmpIssuerKeys = getMappedKeys([
      ...coreProfilesOf(trusted),
      ...cores.flatMap((core) => (core instanceof Error ? [] : [{ core }])),
    ]);
    const resultOps = await Promise.all(
      decoded.map(async (op, opIndex): Promise<OpVerificationResult> => {
        const at = pointer("originators", opIndex);
        const core = cores[opIndex];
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
    if (!isVerifiedOps(resultOps)) {
      const verifyFailedIndexes = resultOps
        .map((op, index) => (op instanceof OpVerifyFailed ? index : null))
        .filter((i): i is number => i !== null);

      const msg =
        verifyFailedIndexes.length > 0
          ? `Originator Profile Set verify failed (${verifyFailedIndexes.map((i) => `OP[${i}]`).join(", ")})`
          : "Originator Profile Set verify failed";

      return new OpsVerifyFailed(msg, resultOps);
    }

    return verifyAnnotationIssuerAccreditation(
      resultOps,
      issuer,
      logger,
      trusted,
    );
  }
  return verify;
}

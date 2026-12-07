import { convertOp, type Collector, type OriginatorPayload } from "./convert";
import { pointer } from "./pointer";

/**
 * 一部の要素だけを検証した Originator Profile Set の結果を、入力と同じ件数の
 * 復号ペイロードに展開する
 *
 * 検証しなかった要素は `{ core: null }` とし、収集物に何も加えない。
 * @param results 検証結果。`indices` と同じ順序
 * @param indices 検証した要素のインデックス
 * @param length 入力の件数
 * @param base 位置を指す JSONPath の基点のプロパティ
 * @param collect 収集先
 */
export function convertOpsAt(
  results: readonly unknown[],
  indices: readonly number[],
  length: number,
  base: string,
  collect: Collector,
): OriginatorPayload[] {
  const byIndex = new Map(
    indices.map((index, position) => [index, results[position]]),
  );
  return Array.from({ length }, (_, index) =>
    byIndex.has(index)
      ? convertOp(byIndex.get(index), pointer(base, index), collect)
      : { core: null },
  );
}

import type { Image } from "@originator-profile/model";
import { createIntegrityMetadata, IntegrityMetadataSet } from "websri";
import type { Logger } from "../logger";
import { warnDigestSriInvalid } from "./digest-sri";

/** 取得した画像と `digestSRI` の照合の結果 */
export type ImageIntegrity =
  /** 一致した */
  | "matched"
  /** 一致しない。使用できるハッシュアルゴリズムがない場合を含む */
  | "mismatched"
  /** `digestSRI` がなく照合できない */
  | "missing";

export type FetchedImage = {
  /** 照合した応答の内容 */
  blob: Blob;
  integrity: ImageIntegrity;
};

async function checkIntegrity(
  data: ArrayBuffer,
  digestSRI: string | undefined,
): Promise<ImageIntegrity> {
  if (!digestSRI) return "missing";
  const expected = new IntegrityMetadataSet(digestSRI);
  const [alg] = expected.strongestHashAlgorithms.filter(Boolean);
  if (!alg) return "mismatched";
  const actual = await createIntegrityMetadata(alg, data);
  return expected.match(actual) ? "matched" : "mismatched";
}

/**
 * 表示する画像を取得し、`digestSRI` と照合する
 *
 * 照合した応答の内容そのものを返す。表示にはこの内容を使い、改めて取得しないこと。
 * 取得し直すと、照合していない画像が表示されうる。
 *
 * NOTE: 後方互換のため、一致しない画像も警告にとどめて内容を返す。
 * @see https://docs.originator-profile.org/opb/context/#the-image-datatype
 * @throws 画像を取得できない場合。一致しない場合とは区別する
 */
export async function fetchImage(
  image: Image,
  options: {
    /** 画像の取得に用いる fetch 実装 */
    fetcher?: typeof fetch;
    /** ロガー (デフォルト: `console`) */
    logger?: Logger;
  } = {},
): Promise<FetchedImage> {
  const { fetcher = fetch, logger = console } = options;
  const response = await fetcher(image.id);
  if (!response.ok) {
    throw new Error(`Failed to fetch image (HTTP ${response.status})`);
  }
  const data = await response.arrayBuffer();
  const integrity = await checkIntegrity(data, image.digestSRI);
  if (integrity === "mismatched") warnDigestSriInvalid(logger, image);
  const type = response.headers.get("content-type") ?? "";
  return { blob: new Blob([data], { type }), integrity };
}

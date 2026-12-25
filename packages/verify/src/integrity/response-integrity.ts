import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js";
import {
  createIntegrityMetadataSet,
  IntegrityMetadata,
  IntegrityMetadataSet,
  type HashAlgorithm,
} from "websri";

const hashes = { sha256, sha384, sha512 };

/**
 * Web Crypto でまとめて計算する本文のサイズの上限
 *
 * Web Crypto は速く、メインスレッドも占有しないが、本文全体をメモリに載せる必要がある。
 */
const WEB_CRYPTO_MAX_BYTES = 64 * 1024 * 1024;

/** 逐次計算でメインスレッドを占有し続ける時間の目安 */
const TIME_SLICE_MS = 10;

/**
 * 逐次計算で一度に計算するサイズ (バイト)
 *
 * Firefox は、溜まった本文を数十 MiB の 1 つの chunk で返すことがある。
 */
const BLOCK_BYTES = 256 * 1024;

/** 溜まっている描画や入力の処理に順番を譲る */
const yieldToEventLoop = () =>
  new Promise<void>((resolve) => {
    // NOTE: setTimeout はバックグラウンドのタブで 1 秒以上の間隔に間引かれるため使わない
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(undefined);
  });

function concat(chunks: ReadonlyArray<Uint8Array>, size: number): ArrayBuffer {
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data.buffer;
}

/* oxlint-disable no-await-in-loop -- 本文は先頭から順に読み込んで計算する */

/**
 * 読み込み済みの `head` に続けて `reader` を最後まで読みながら、ハッシュ値を逐次計算する
 *
 * 計算し終えた分をメモリに残さないよう、`head` は先頭から取り除く。
 */
async function digestIncrementally(
  algs: ReadonlyArray<HashAlgorithm>,
  head: Uint8Array[],
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<IntegrityMetadataSet> {
  const hashers = algs.map((alg) => ({ alg, hash: hashes[alg].create() }));
  let sliceStart = performance.now();

  const update = async (chunk: Uint8Array) => {
    // NOTE: Firefox の content script では chunk がページ側のオブジェクトになり、
    // 1 バイトずつの参照が遅いため、複製してから計算する
    const bytes = new Uint8Array(chunk);

    for (let offset = 0; offset < bytes.byteLength; offset += BLOCK_BYTES) {
      const block = bytes.subarray(offset, offset + BLOCK_BYTES);
      for (const { hash } of hashers) hash.update(block);

      if (performance.now() - sliceStart >= TIME_SLICE_MS) {
        await yieldToEventLoop();
        sliceStart = performance.now();
      }
    }
  };

  for (let chunk = head.shift(); chunk; chunk = head.shift()) {
    await update(chunk);
  }

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    await update(value);
  }

  return new IntegrityMetadataSet(
    hashers.map(
      ({ alg, hash }) =>
        new IntegrityMetadata({
          alg,
          val: btoa(String.fromCharCode(...hash.digest())),
        }),
    ),
  );
}

/**
 * レスポンスの本文から Integrity Metadata を作成する
 *
 * 本文が `maxBytes` を超える場合は、全体をメモリに載せず、読み込みながらハッシュ値を計算する。
 */
export async function createResponseIntegrity(
  algs: ReadonlyArray<HashAlgorithm>,
  res: Response,
  maxBytes = WEB_CRYPTO_MAX_BYTES,
): Promise<IntegrityMetadataSet> {
  // NOTE: 読み取り済みの本文を getReader() で読むと空に見えるため、arrayBuffer() で失敗させる
  if (!res.body || res.bodyUsed) {
    return await createIntegrityMetadataSet(algs, await res.arrayBuffer());
  }

  const reader = res.body.getReader();
  const head: Uint8Array[] = [];
  let size = 0;

  // NOTE: Content-Length は無い場合や圧縮後のサイズの場合があるため、実際に読んだ量で判断する
  while (size <= maxBytes) {
    const { done, value } = await reader.read();
    if (done) {
      return await createIntegrityMetadataSet(algs, concat(head, size));
    }
    head.push(value);
    size += value.byteLength;
  }

  return await digestIncrementally(algs, head, reader);
}

/* oxlint-enable no-await-in-loop */

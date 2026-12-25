import type { Image } from "@originator-profile/model";
import { fetchImage } from "@originator-profile/verify";

/** 保持する画像の数の上限 */
const MAX_ENTRIES = 100;

type Entry = {
  promise: Promise<string>;
  /** 取得と照合を終えた画像の blob: URL */
  url?: string;
};

const entries = new Map<string, Entry>();

export const imageKeyOf = ({ id, digestSRI = "" }: Image): string =>
  JSON.stringify([id, digestSRI]);

function evict() {
  for (const [key, { url }] of entries) {
    if (entries.size <= MAX_ENTRIES) return;
    // NOTE: 取得中のものは残す
    if (!url) continue;
    entries.delete(key);
    URL.revokeObjectURL(url);
  }
}

/** 取得と照合を終えた画像の blob: URL。まだなければ undefined */
export const peekImageUrl = (image: Image): string | undefined =>
  entries.get(imageKeyOf(image))?.url;

/**
 * 画像を取得して照合し、照合した内容を指す blob: URL を得る
 *
 * 同じ画像を何か所に表示しても、取得は 1 回で済ませる。取得できなかったものは
 * 保持せず、次に求められたときに取得し直す。
 * @throws 画像を取得できない場合
 */
export function loadImageUrl(image: Image): Promise<string> {
  const key = imageKeyOf(image);
  const found = entries.get(key);
  if (found) return found.promise;

  const entry: Entry = {
    promise: fetchImage(image).then(
      ({ blob }) => {
        entry.url = URL.createObjectURL(blob);
        evict();
        return entry.url;
      },
      (error) => {
        entries.delete(key);
        throw error;
      },
    ),
  };
  entries.set(key, entry);
  return entry.promise;
}

import type { Image } from "@originator-profile/model";
import { verifyImageDigestSri } from "@originator-profile/verify";
import { useEffect, useState } from "react";

/** 取得を終えるまで表示する空の画像 */
export const pendingImageUrl =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";

/** 必ず読み込みに失敗する画像 */
const brokenImageUrl = "data:,";

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () =>
      reject(new Error("Failed to read the image", { cause: reader.error }));
    reader.readAsDataURL(blob);
  });

/**
 * VC の画像 (image、logo) を取得し、digestSRI と照合した応答を data URL にする
 *
 * NOTE: 画像の URL を表示に使うと取得し直すことになり、照合したものと異なる
 * 画像を表示しうる
 * @returns 表示する画像の URL。取得できなければ、読み込みに失敗する画像の URL
 */
export async function loadCredentialImage(image: Image): Promise<string> {
  try {
    const response = await fetch(image.id);
    await verifyImageDigestSri(image, {
      fetcher: async () => response.clone(),
    });
    return await toDataUrl(await response.blob());
  } catch {
    return brokenImageUrl;
  }
}

/**
 * VC の画像の、表示する URL を得る
 * @see {@link loadCredentialImage}
 * @returns 画像が無ければ undefined
 */
export function useCredentialImage(image?: Image): string | undefined {
  const { id, digestSRI } = image ?? {};
  const [loaded, setLoaded] = useState<{ image: Image; url: string }>();
  useEffect(() => {
    if (id === undefined) return;
    let current = true;
    const image = { id, digestSRI };
    void loadCredentialImage(image).then((url) => {
      if (current) setLoaded({ image, url });
    });
    return () => {
      current = false;
    };
  }, [id, digestSRI]);

  if (id === undefined) return undefined;
  return loaded?.image.id === id && loaded.image.digestSRI === digestSRI
    ? loaded.url
    : pendingImageUrl;
}

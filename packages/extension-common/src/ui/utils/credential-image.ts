import type { Image } from "@originator-profile/model";
import { verifyImageDigestSri } from "@originator-profile/verify";
import { useEffect, useState } from "react";

/** 取得を終えるまで表示する空の画像 */
export const pendingImageUrl =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";

/** 必ず読み込みに失敗する画像 */
const brokenImageUrl = "data:,";

/** オーバーレイに渡す画像の長辺の画素数。表示する大きさの 2 倍を超える値にする */
const overlayImageSize = 128;

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () =>
      reject(new Error("Failed to read the image", { cause: reader.error }));
    reader.readAsDataURL(blob);
  });

/** 画像を区別するキー。URL が同じでも digestSRI が異なれば別の画像とみなす */
export const imageKeyOf = ({ id, digestSRI }: Image) =>
  JSON.stringify([id, digestSRI]);

/** VC の画像 (image、logo) を一度だけ取得し、digestSRI と照合する */
async function fetchCredentialImage(image: Image) {
  const response = await fetch(image.id, { credentials: "omit" });
  if (!response.ok) {
    throw new Error(`Failed to fetch the image: HTTP ${response.status}`);
  }
  const matched = await verifyImageDigestSri(image, {
    fetcher: async () => response.clone(),
  });
  return { matched, url: await toDataUrl(await response.blob()) };
}

/**
 * VC の画像を取得し、digestSRI と照合した応答を data URL にする
 *
 * NOTE: 画像の URL を表示に使うと取得し直すことになり、照合したものと異なる
 * 画像を表示しうる
 * @returns 表示する画像の URL。取得できなければ、読み込みに失敗する画像の URL
 */
export async function loadCredentialImage(image: Image): Promise<string> {
  try {
    return (await fetchCredentialImage(image)).url;
  } catch (error) {
    console.error(error);
    return brokenImageUrl;
  }
}

async function toPngDataUrl(url: string): Promise<string> {
  const element = document.createElement("img");
  element.src = url;
  await element.decode();
  const { naturalWidth, naturalHeight } = element;
  // NOTE: 寸法のない SVG では 0 になりうる
  const scale =
    overlayImageSize / Math.max(naturalWidth, naturalHeight, 1);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(naturalWidth * scale) || overlayImageSize;
  canvas.height = Math.ceil(naturalHeight * scale) || overlayImageSize;
  canvas
    .getContext("2d")
    ?.drawImage(element, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/**
 * オーバーレイに表示する、VC の画像の URL を得る
 *
 * NOTE: オーバーレイに渡したものは閲覧中のページから読める。拡張機能は CORS の
 * 制限を受けずに取得できるため、digestSRI と一致した応答だけを渡す。それ以外は
 * 元の URL を渡し、ページの権限で読み込ませる
 * @returns 一致すれば PNG の data URL。取得できなければ undefined
 */
export async function loadOverlayImage(
  image: Image,
): Promise<string | undefined> {
  try {
    const { matched, url } = await fetchCredentialImage(image);
    return matched ? await toPngDataUrl(url) : image.id;
  } catch (error) {
    console.error(error);
    return undefined;
  }
}

/**
 * VC の画像の、表示する URL を得る
 * @param load 画像を取得する関数。オーバーレイに渡すなら {@link loadOverlayImage}
 * @returns 画像が無ければ undefined
 */
export function useCredentialImage(
  image?: Image,
  load: (image: Image) => Promise<string | undefined> = loadCredentialImage,
): string | undefined {
  const { id, digestSRI } = image ?? {};
  const [loaded, setLoaded] = useState<{ image: Image; url?: string }>();
  useEffect(() => {
    if (id === undefined) return;
    let current = true;
    const image = { id, digestSRI };
    void load(image).then((url) => {
      if (current) setLoaded({ image, url });
    });
    return () => {
      current = false;
    };
  }, [id, digestSRI, load]);

  if (id === undefined) return undefined;
  return loaded?.image.id === id && loaded.image.digestSRI === digestSRI
    ? loaded.url
    : pendingImageUrl;
}

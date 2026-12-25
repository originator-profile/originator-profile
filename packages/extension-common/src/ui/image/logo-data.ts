import type { Image } from "@originator-profile/model";
import { loadImageUrl } from "./image-store";

/** ロゴの長辺の画素数の上限。オーバーレイで表示する大きさの 2 倍を超える値にする */
const MAX_EDGE = 128;

/** 縦横比を保ち、長辺を {@link MAX_EDGE} に収めた大きさ */
export function logoSizeOf(width: number, height: number) {
  // NOTE: 大きさの指定がない SVG では 0 になりうる
  if (!width || !height) return { width: MAX_EDGE, height: MAX_EDGE };
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * ロゴを取得して照合し、オーバーレイに渡せる PNG の data: URL にする
 *
 * オーバーレイはページの文脈で動くため、取得と照合は拡張機能のページで済ませ、
 * 照合した内容だけを渡す。
 * @throws 画像を取得できない、または画像として読み込めない場合
 */
export async function loadLogoData(image: Image): Promise<string> {
  const element = document.createElement("img");
  element.src = await loadImageUrl(image);
  await element.decode();
  const canvas = document.createElement("canvas");
  Object.assign(
    canvas,
    logoSizeOf(element.naturalWidth, element.naturalHeight),
  );
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Failed to get canvas context");
  context.drawImage(element, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

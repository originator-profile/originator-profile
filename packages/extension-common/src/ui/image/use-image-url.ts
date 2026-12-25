import type { Image } from "@originator-profile/model";
import { useEffect, useState } from "react";
import { imageKeyOf, loadImageUrl, peekImageUrl } from "./image-store";
import { reportImageError } from "./report-image-error";

/** 表示する画像の状態 */
export type ImageUrlState =
  /** 画像の指定がない */
  | { status: "none" }
  /** 取得と照合をしている */
  | { status: "loading" }
  | { status: "loaded"; url: string }
  /** 取得できない、または画像として読み込めない */
  | { status: "failed" };

/**
 * 画像を取得して照合し、照合した内容の URL を得る
 *
 * 拡張機能のページで使うこと。ページに重ねるオーバーレイはページの CSP と CORS の
 * 制約を受けるため、loadLogoData  で得た画像を渡して表示する。
 * @returns 状態と、画像として読み込めなかったことを知らせる関数
 */
export function useImageUrl(
  image: Image | undefined,
): [ImageUrlState, () => void] {
  const key = image && imageKeyOf(image);
  const { id, digestSRI } = image ?? {};
  const [settled, setSettled] = useState<{ key: string; url?: string }>();

  // NOTE: 検証の状態が変わるたびに image は作り直される。取得し直すのは中身が
  // 変わったときだけにする
  useEffect(() => {
    if (!id) return;
    let current = true;
    const source = { id, digestSRI };
    const key = imageKeyOf(source);
    loadImageUrl(source).then(
      (url) => {
        if (current) setSettled({ key, url });
      },
      () => {
        reportImageError(id);
        if (current) setSettled({ key });
      },
    );
    return () => {
      current = false;
    };
  }, [id, digestSRI]);

  const fail = () => {
    if (!image || !key) return;
    reportImageError(image.id);
    setSettled({ key });
  };

  if (!image || !key) return [{ status: "none" }, fail];
  if (settled?.key === key) {
    return [
      settled.url
        ? { status: "loaded", url: settled.url }
        : { status: "failed" },
      fail,
    ];
  }
  // NOTE: ほかの場所で取得済みなら、最初の描画から表示する
  const url = peekImageUrl(image);
  return [url ? { status: "loaded", url } : { status: "loading" }, fail];
}

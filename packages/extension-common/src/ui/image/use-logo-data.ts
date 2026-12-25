import type { Image } from "@originator-profile/model";
import { useEffect, useState } from "react";
import { imageKeyOf } from "./image-store";
import { loadLogoData } from "./logo-data";
import { reportImageError } from "./report-image-error";

/**
 * オーバーレイに渡すロゴを得る
 * @returns 照合済みのロゴ (PNG の data: URL)。取得を終えるまでと、表示できないときは undefined
 */
export function useLogoData(image: Image | undefined): string | undefined {
  const { id, digestSRI } = image ?? {};
  const [settled, setSettled] = useState<{ key: string; data: string }>();
  useEffect(() => {
    if (!id) return;
    let current = true;
    const source = { id, digestSRI };
    loadLogoData(source).then(
      (data) => {
        if (current) setSettled({ key: imageKeyOf(source), data });
      },
      () => reportImageError(id),
    );
    return () => {
      current = false;
    };
  }, [id, digestSRI]);
  return image && settled?.key === imageKeyOf(image) ? settled.data : undefined;
}

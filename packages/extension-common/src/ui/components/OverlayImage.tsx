import { useEffect, useRef, type ComponentProps } from "react";
import { twMerge } from "tailwind-merge";
import { pendingImageUrl } from "../utils/credential-image";
import Image from "./Image";

async function draw(canvas: HTMLCanvasElement, url: string) {
  const bytes = Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) =>
    c.charCodeAt(0),
  );
  const bitmap = await createImageBitmap(new Blob([bytes]));
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
}

type Props = Omit<ComponentProps<typeof Image>, "cover" | "onError">;

/**
 * オーバーレイに表示する VC の画像
 *
 * NOTE: オーバーレイはページの CSP に従う。data URL は img 要素では img-src に
 * 阻まれうるため、canvas に描く
 * @see loadOverlayImage
 */
function OverlayImage(props: Props) {
  const { className, src, alt, width, height } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const isData = src?.startsWith("data:") ?? false;
  useEffect(() => {
    if (!isData || !src || src === pendingImageUrl || !canvas.current) return;
    draw(canvas.current, src).catch((error) => console.error(error));
  }, [isData, src]);

  if (!isData) return <Image {...props} />;
  return (
    <span
      className={twMerge(
        "flex justify-center items-center overflow-hidden",
        className,
      )}
      style={{ height, minWidth: width }}
    >
      <canvas
        ref={canvas}
        width={0}
        height={0}
        style={{ maxWidth: width, maxHeight: height }}
        role="img"
        aria-label={alt}
      />
    </span>
  );
}

export default OverlayImage;

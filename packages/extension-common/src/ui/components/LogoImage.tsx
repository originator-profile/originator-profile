import { useEffect, useRef, useState } from "react";
import { twMerge } from "tailwind-merge";

type Props = {
  className?: string;
  /** loadLogoData で得た、照合済みのロゴ (PNG の data: URL) */
  data?: string;
  /** ロゴがないときの代わりの画像 */
  placeholderSrc: string;
  alt: string;
  width: number;
  height: number;
};

async function decode(data: string): Promise<ImageBitmap> {
  const bytes = Uint8Array.from(atob(data.slice(data.indexOf(",") + 1)), (c) =>
    c.charCodeAt(0),
  );
  return createImageBitmap(new Blob([bytes], { type: "image/png" }));
}

/**
 * オーバーレイでのロゴの表示
 *
 * NOTE: オーバーレイはページの CSP を引き継ぐ。img 要素では data: や blob: の
 * URL が img-src に阻まれうるため、canvas に描く
 */
function LogoImage({
  className,
  data,
  placeholderSrc,
  alt,
  width,
  height,
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState<string>();
  useEffect(() => {
    if (!data) return;
    let current = true;
    decode(data).then(
      (bitmap) => {
        if (current && canvas.current) {
          canvas.current.width = bitmap.width;
          canvas.current.height = bitmap.height;
          canvas.current.getContext("2d")?.drawImage(bitmap, 0, 0);
          setDrawn(data);
        }
        bitmap.close();
      },
      (error) => console.error(error),
    );
    return () => {
      current = false;
    };
  }, [data]);
  const visible = data !== undefined && drawn === data;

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
        className={visible ? "object-contain" : "hidden"}
        style={{ maxWidth: width, maxHeight: height }}
        role={alt ? "img" : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
      />
      {!visible && (
        <img
          className="w-auto object-contain"
          style={{ maxWidth: width, maxHeight: height }}
          src={placeholderSrc}
          alt={alt}
          width={width}
          height={height}
        />
      )}
    </span>
  );
}

export default LogoImage;

import type { Image as ImageSource } from "@originator-profile/model";
import { twMerge } from "tailwind-merge";
import { useImageUrl } from "../image";

type Props = {
  className?: string;
  /** VC に記載された画像。取得して digestSRI と照合した内容を表示する */
  image?: ImageSource;
  /** 画像がないか、表示できないときの代わりの画像 */
  placeholderSrc: string;
  alt: string;
  width: number;
  height: number;
  cover?: boolean;
};

/**
 * VC に記載された画像の表示
 *
 * NOTE: 拡張機能のページで使うこと。オーバーレイでは LogoImage を使う
 */
function Image({
  className,
  image,
  placeholderSrc,
  alt,
  width,
  height,
  cover = false,
}: Props) {
  const [state, fail] = useImageUrl(image);
  const loaded = state.status === "loaded";
  // NOTE: 取得を終えるまでは何も表示せず、代わりの画像がちらつかないようにする
  const placeholder = state.status === "loading" ? undefined : placeholderSrc;
  return (
    <span
      className={twMerge(
        "flex justify-center items-center overflow-hidden",
        className,
      )}
      style={{ height, minWidth: width }}
    >
      <img
        className={twMerge("w-auto", cover ? "object-cover" : "object-contain")}
        style={
          cover ? { width, height } : { maxWidth: width, maxHeight: height }
        }
        src={loaded ? state.url : placeholder}
        alt={alt}
        width={width}
        height={height}
        onError={loaded ? fail : undefined}
      />
    </span>
  );
}

export default Image;

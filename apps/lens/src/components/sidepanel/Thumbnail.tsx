import { useCredentialImage } from "@originator-profile/extension-common/ui";
import type { Image } from "@originator-profile/model";

/** コンテンツのサムネイル。読み込めなければ onError で知らせる */
export function Thumbnail({
  image,
  onError,
}: {
  image: Image;
  onError: () => void;
}) {
  const src = useCredentialImage(image);
  return (
    <img
      className="h-14 w-21 shrink-0 rounded-md object-cover"
      src={src}
      alt=""
      crossOrigin="anonymous"
      onError={onError}
      width={84}
      height={56}
    />
  );
}

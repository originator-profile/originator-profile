import type { Image as ImageData } from "@originator-profile/model";
import type { ComponentProps } from "react";
import { useCredentialImage } from "../utils/credential-image";
import Image from "./Image";

const isJa = () => {
  const locale = navigator.language || "en";
  return locale.startsWith("ja");
};

const getDocumentLink = () => {
  return `https://docs.originator-profile.org/${isJa() ? "ja" : "en"}/troubleshooting/image-access-error/`;
};

const documentLink = getDocumentLink();

type Props = Omit<ComponentProps<typeof Image>, "src" | "onError"> & {
  image?: ImageData;
};

/** VC の画像 (image、logo)。無ければ placeholderSrc を表示する */
function CredentialImage({ image, ...props }: Props) {
  const src = useCredentialImage(image);
  return (
    <Image
      {...props}
      src={src}
      onError={() => {
        const message = isJa()
          ? `[Originator Profile] 画像の読み込みに失敗しました: ${image?.id}\n対処法: ${documentLink}`
          : `[Originator Profile] Failed to load image: ${image?.id}\nTroubleshooting: ${documentLink}`;
        console.error(message);
      }}
    />
  );
}

export default CredentialImage;

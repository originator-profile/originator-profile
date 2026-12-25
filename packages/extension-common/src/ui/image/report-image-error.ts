const isJa = () => {
  const locale = navigator.language || "en";
  return locale.startsWith("ja");
};

/** 画像を表示できないことを、対処法とともに知らせる */
export function reportImageError(id: string) {
  const documentLink = `https://docs.originator-profile.org/${isJa() ? "ja" : "en"}/troubleshooting/image-access-error/`;
  const message = isJa()
    ? `[Originator Profile] 画像の読み込みに失敗しました: ${id}\n対処法: ${documentLink}`
    : `[Originator Profile] Failed to load image: ${id}\nTroubleshooting: ${documentLink}`;
  console.error(message);
}

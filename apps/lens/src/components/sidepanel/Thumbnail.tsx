import type { ImageUrlState } from "@originator-profile/extension-common/ui";

/** サムネイルの場所を確保するか。表示できないと分かったら確保しない */
export const hasThumbnail = ({ status }: ImageUrlState): boolean =>
  status === "loading" || status === "loaded";

/** コンテンツのサムネイル。表示できなければ何も出さない */
export function Thumbnail({
  state,
  onError,
}: {
  /** 画像の取得と照合の状態 */
  state: ImageUrlState;
  /** 画像として読み込めなかったとき */
  onError: () => void;
}) {
  if (!hasThumbnail(state)) return null;
  return (
    <img
      className="h-14 w-21 shrink-0 rounded-md object-cover"
      // NOTE: 取得を終えるまでは、大きさだけを確保する
      src={state.status === "loaded" ? state.url : undefined}
      alt=""
      onError={onError}
      width={84}
      height={56}
    />
  );
}

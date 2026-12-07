import type { WebMediaProfile } from "@originator-profile/model";

/**
 * 表示する組織名を得る
 *
 * NOTE: Web Media Profile の name は法人番号公表サイトの商号から自動で入力されて
 * おり、英数字や記号が全角で収録されている。NFKC で正規化して表示する。
 * @param wmp Web Media Profile
 */
export const orgNameOf = (wmp: WebMediaProfile): string =>
  wmp.credentialSubject.name.normalize("NFKC");

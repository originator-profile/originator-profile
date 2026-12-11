import type { WebMediaProfile } from "@originator-profile/model";

/** 種類 (credentialSubject.type) を判別できる Profile Annotation */
type TypedAnnotation = { credentialSubject: { type: string } };

/** 欠けた文字の印 (FULLWIDTH LOW LINE) */
const MISSING_CHARACTER = "\uFF3F";

/**
 * 日本の法人番号由来の文字列 (商号・所在地) を表示用に正規化する
 *
 * NOTE: 法人番号公表サイトのデータは英数字や符号を全角で収録しているため、
 * 半角にしたい文字だけを置き換える。NFKC は CJK 互換漢字 (例: U+FA4C) を
 * 統合漢字に変えて法人表記の字体を失わせるので使わない。
 * `＿` は JIS 外字の代わりに置かれた欠けた文字の印なので残す。`―` `─` は
 * 番地の区切りにも長音の代わりにも使われるため、英数字に挟まれたときだけ
 * `-` にする。
 * @param text 商号または所在地
 */
export const normalizeJpCorporateText = (text: string): string =>
  text
    .replace(/[\uFF01-\uFF5E]/g, (c) =>
      c === MISSING_CHARACTER
        ? c
        : String.fromCharCode(c.charCodeAt(0) - 0xfee0),
    )
    .replace(/\u3000/g, " ")
    .replace(/\u2010/g, "-")
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/(?<=[0-9A-Za-z])[\u2015\u2500](?=[0-9A-Za-z])/g, "-");

/**
 * 欠けた文字を含むか
 * @param text 商号または所在地
 */
export const hasMissingCharacter = (text: string): boolean =>
  text.includes(MISSING_CHARACTER);

/**
 * 日本の組織実在証 (JP-OrganizationExistenceCertificate) を持つか
 * @param annotations 発信者の Profile Annotation。null は検証できなかったもの
 */
export const hasJpExistenceCertificate = (
  annotations: ReadonlyArray<TypedAnnotation | null> | undefined,
): boolean =>
  annotations?.some(
    (annotation) =>
      annotation?.credentialSubject.type ===
      "JP-OrganizationExistenceCertificate",
  ) ?? false;

/**
 * 表示する組織名を得る
 *
 * 日本の組織実在証を持つ発信者の組織名は、法人番号由来の文字列として正規化する。
 * @param wmp Web Media Profile
 * @param annotations 同じ発信者の Profile Annotation
 */
export const orgNameOf = (
  wmp: WebMediaProfile,
  annotations: ReadonlyArray<TypedAnnotation | null> | undefined,
): string => {
  const { name } = wmp.credentialSubject;
  return hasJpExistenceCertificate(annotations)
    ? normalizeJpCorporateText(name)
    : name;
};

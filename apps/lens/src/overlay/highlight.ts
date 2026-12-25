import { orgNameOf } from "@originator-profile/extension-common/utils/org-name";
import type { Image } from "@originator-profile/model";
import type { Organization, TabView } from "../view";
import type { Highlight, HighlightLabel } from "./protocol";

type Ready = Extract<TabView, { state: "ready" }>;

/**
 * 組織のタグ。名前が無ければ出さない
 * @param logo 照合済みのロゴ
 */
export function labelOf(
  organization?: Organization,
  logo?: string,
): HighlightLabel | undefined {
  const media = organization?.media;
  if (!media) return undefined;
  return {
    name: orgNameOf(media, organization.annotations),
    logo,
    country: organization.country,
  };
}

/**
 * 開いているアコーディオンの組織のロゴ
 *
 * オーバーレイはページの文脈で動くため、取得と照合は拡張機能のページで済ませる
 */
export function logoOf(
  { site, contents, issuers }: Ready,
  openKey: string | undefined,
): Image | undefined {
  const content = contents.find(({ key }) => key === openKey);
  const organization =
    openKey === "site"
      ? site.state === "present"
        ? site.operator
        : undefined
      : content && issuers.get(content.issuer);
  return organization?.media?.credentialSubject.logo;
}

/**
 * 開いているアコーディオンに対応する、ページ上の強調
 * @param view タブの表示
 * @param openKey 開いているアコーディオン。Web サイトの運営者は "site"、コンテンツは key
 * @param logo {@link logoOf} の画像を取得して照合したもの
 * @returns 強調しなければ undefined
 */
export function highlightOf(
  { site, contents, issuers }: Ready,
  openKey: string | undefined,
  logo?: string,
): Highlight | undefined {
  if (openKey === "site") {
    const label = site.state === "present" && labelOf(site.operator, logo);
    return label ? { kind: "page", label } : undefined;
  }
  const content = contents.find(({ key }) => key === openKey);
  if (!content) return undefined;
  return {
    kind: "content",
    key: content.key,
    frames: content.frames,
    targets: content.attestation.target,
    label: labelOf(issuers.get(content.issuer), logo),
  };
}

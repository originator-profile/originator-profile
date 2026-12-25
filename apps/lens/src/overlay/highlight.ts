import { orgNameOf } from "@originator-profile/extension-common/utils/org-name";
import type { Organization, TabView } from "../view";
import type { Highlight, HighlightLabel } from "./protocol";

type Ready = Extract<TabView, { state: "ready" }>;

/** 組織のタグ。名前が無ければ出さない */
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
 * 開いているアコーディオンの組織
 * @param view タブの表示
 * @param openKey 開いているアコーディオン。Web サイトの運営者は "site"、コンテンツは key
 */
export function openOrganizationOf(
  { site, contents, issuers }: Ready,
  openKey: string | undefined,
): Organization | undefined {
  if (openKey === "site") {
    return site.state === "present" ? site.operator : undefined;
  }
  const content = contents.find(({ key }) => key === openKey);
  return content && issuers.get(content.issuer);
}

/**
 * 開いているアコーディオンに対応する、ページ上の強調
 * @param view タブの表示
 * @param openKey 開いているアコーディオン。{@link openOrganizationOf} と同じ
 * @param logo 開いているアコーディオンの組織の、表示するロゴの URL
 * @returns 強調しなければ undefined
 */
export function highlightOf(
  view: Ready,
  openKey: string | undefined,
  logo?: string,
): Highlight | undefined {
  const label = labelOf(openOrganizationOf(view, openKey), logo);
  if (openKey === "site") return label && { kind: "page", label };
  const content = view.contents.find(({ key }) => key === openKey);
  if (!content) return undefined;
  return {
    kind: "content",
    key: content.key,
    frames: content.frames,
    targets: content.attestation.target,
    label,
  };
}

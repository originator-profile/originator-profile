import {
  FramesVerifiedCas,
  MediaObjectCa,
  SupportedVerifiedCa,
  SupportedVerifiedCas,
  getContentType,
  isArticleLike,
  isMediaObject,
  listCas,
  overlayExtensionMessenger,
} from "@originator-profile/extension-common";
import {
  AdvertisementTable,
  ArticleTable,
  CredentialImage,
  Description,
  MediaObjectTable,
  _,
} from "@originator-profile/extension-common/ui";
import placeholderLogoMainUrl from "@originator-profile/extension-common/ui/assets/placeholder-logo-main.png";
import {
  AdvertisementCA,
  AdvertorialCA,
  ArticleCA,
  WebMediaProfile,
} from "@originator-profile/model";
import type { VerifiedOps } from "@originator-profile/verify";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { buildPublUrl } from "../../utils/routes";
import CaFilter from "../CaFilter";
import CaSelector from "../CaSelector";
import ReliabilityGuide from "../ReliabilityGuide";
import WebMediaProfileSummaryCard from "../WebMediaProfileSummaryCard";
import { useOverlayIssuers } from "../overlay/use-overlay-issuers";
import { BidResponse } from "../rtb";

type CredentialsProps = {
  ca: SupportedVerifiedCa;
  cas: SupportedVerifiedCas;
  ops: VerifiedOps;
  orgPath?: { pathname: string; search: string };
  wmp?: WebMediaProfile;
  /** 表示する組織名 */
  orgName?: string;
  framesCas: FramesVerifiedCas;
};

export function Credentials(props: CredentialsProps) {
  const [caListType, setCaListType] =
    useState<Parameters<typeof listCas>[1]>("All");
  const { tabId } = useParams<{ tabId: string }>();

  const issuers = useOverlayIssuers(props.ops, props.cas, Number(tabId));

  const navigate = useNavigate();

  const filteredCas = listCas(props.cas, caListType);

  function onFilterUpdate(newFilterType: Parameters<typeof listCas>[1]) {
    setCaListType(newFilterType);
    const newlyFilteredCas = listCas(props.cas, newFilterType);
    const [ca] = newlyFilteredCas;

    // フィルター結果が空でもオーバーレイを更新する
    void overlayExtensionMessenger.sendMessage(
      "enter",
      {
        framesCas: props.framesCas,
        activeCa: ca ?? null,
        issuers,
        filterType: newFilterType,
      },
      Number(tabId),
    );

    if (ca) {
      void navigate(buildPublUrl(tabId, ca.attestation.doc));
    }
  }

  const handleClickCa = async (ca: SupportedVerifiedCa) => {
    void overlayExtensionMessenger.sendMessage(
      "enter",
      {
        framesCas: props.framesCas,
        activeCa: ca,
        issuers,
        filterType: caListType,
      },
      Number(tabId),
    );
  };

  const contentType = getContentType(props.ca);
  const ca = props.ca.attestation.doc;

  const renderWebMediaProfileSummaryCard = () => {
    return props.orgPath && props.wmp && props.orgName !== undefined ? (
      <div className="mb-3" data-testid="ps-json-holder">
        <WebMediaProfileSummaryCard
          to={props.orgPath}
          wmp={props.wmp}
          name={props.orgName}
        />
      </div>
    ) : (
      <div>
        <h1
          className="text-base text-center mb-6"
          data-testid="web-media-profile-missing"
        >
          {_("WebMediaProfile_Missing")}
        </h1>
        <p className="whitespace-pre-line text-xs text-gray-700 text-center leading-5">
          {_("WebMediaProfile_Missing_Reason")}
        </p>
      </div>
    );
  };

  return (
    <div data-testid="cas" className="flex">
      <div className="flex flex-col border-r border-gray-200">
        <CaFilter
          caListType={caListType}
          setCaListType={onFilterUpdate}
          cas={props.cas}
        />
        <nav className="shrink-0 w-16 overflow-y-auto bg-white sticky top-0 z-10 border-t border-gray-200">
          <CaSelector filteredCas={filteredCas} onClickCa={handleClickCa} />
        </nav>
      </div>
      <main className="flex-1">
        <div className="bg-gray-100 min-h-screen p-4">
          <div className="pt-4">
            <ReliabilityGuide className="mb-3" contentType={contentType} />
            {renderWebMediaProfileSummaryCard()}
            <hr className="mb-3" />
            <div className="flex flex-row gap-3 mb-2">
              <CredentialImage
                className="shrink-0 bg-white rounded-md"
                image={ca.credentialSubject.image}
                placeholderSrc={placeholderLogoMainUrl}
                alt=""
                width={120}
                height={80}
              />
              <div>
                <p className="text-sm text-gray-900 font-bold">
                  {isArticleLike(ca.credentialSubject)
                    ? ca.credentialSubject.headline
                    : (ca.credentialSubject.name ??
                      _("Credentials_UntitledContent"))}
                </p>
              </div>
            </div>
            {isArticleLike(ca.credentialSubject) && (
              <ArticleTable
                className="mb-1 w-full"
                article={ca as ArticleCA | AdvertorialCA}
              />
            )}
            {ca.credentialSubject.type === "OnlineAd" && (
              <>
                <AdvertisementTable
                  className="mb-1 w-full"
                  advertisement={ca as AdvertisementCA}
                />
                <BidResponse
                  className="w-full py-1"
                  tabId={Number(tabId)}
                  advertisement={ca as AdvertisementCA}
                />
              </>
            )}
            {isMediaObject(ca.credentialSubject) && (
              <MediaObjectTable
                className="mb-1 w-full"
                mediaObject={ca as MediaObjectCa}
              />
            )}
            {ca.credentialSubject.description && (
              <Description description={ca.credentialSubject.description} />
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

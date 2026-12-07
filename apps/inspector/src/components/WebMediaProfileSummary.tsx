import IconGgCheckO from "@iconify-react/gg/check-o";
import { Image, _ } from "@originator-profile/extension-common/ui";
import logomarkUrl from "@originator-profile/extension-common/ui/assets/logomark.svg";
import placeholderLogoMainUrl from "@originator-profile/extension-common/ui/assets/placeholder-logo-main.png";
import { orgNameOf } from "@originator-profile/extension-common/utils/org-name";
import { WebMediaProfile } from "@originator-profile/model";

type Props = {
  wmp: WebMediaProfile;
};

function WebMediaProfileSummary({ wmp }: Props) {
  return (
    <div className="flex items-center gap-2">
      <Image
        className="shrink-0 border box-content rounded-sm border-gray-200"
        src={wmp.credentialSubject.logo?.id}
        placeholderSrc={placeholderLogoMainUrl}
        alt=""
        width={52}
        height={52}
      />
      <div className="flex flex-col space-y-1">
        <div className="flex flex-row space-x-1">
          <p className="text-base font-bold">{orgNameOf(wmp)}</p>
          <img src={logomarkUrl} alt="" width={18} height={16} />
        </div>
        <div className="flex flex-row flex-wrap gap-1">
          {wmp.credentialSubject.informationTransmissionPolicy && (
            <p className="jumpu-tag rounded-full px-2 text-xs text-gray-600">
              <IconGgCheckO className="inline mr-1" height="1em" />
              {_("WebMediaProfileSummary_InformationTransmissionPolicy")}
            </p>
          )}
          {wmp.credentialSubject.publishingPrinciple && (
            <p className="jumpu-tag rounded-full px-2 text-xs text-gray-600">
              <IconGgCheckO className="inline mr-1" height="1em" />
              {_("WebMediaProfileSummary_EditorialGuidelines")}
            </p>
          )}
          {wmp.credentialSubject.privacyPolicy && (
            <p className="jumpu-tag rounded-full px-2 text-xs text-gray-600">
              <IconGgCheckO className="inline mr-1" height="1em" />
              {_("WebMediaProfileSummary_PrivacyPolicy")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export default WebMediaProfileSummary;

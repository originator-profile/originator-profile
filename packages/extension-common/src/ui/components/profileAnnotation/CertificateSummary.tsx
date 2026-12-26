import { Certificate, getAnnotationPolicy } from "@originator-profile/verify";
import { twMerge } from "tailwind-merge";
import type { VerifiedOpsWithSource } from "../../../credentials/types";
import placeholderLogoMainUrl from "../../assets/placeholder-logo-main.png";
import { _ } from "../../utils";
import CredentialImage from "../CredentialImage";
import { useProfileAnnotatorName } from "./use-profile-annotator-name";

type Props = {
  className?: string;
  certificate: Certificate;
  onClick: (certificate: Certificate) => void;
  ops?: VerifiedOpsWithSource;
};

export function CertificateSummary({
  className,
  certificate,
  ops,
  onClick,
}: Props) {
  const handleClick = () => onClick(certificate);
  const issuerName = useProfileAnnotatorName(ops ?? [], certificate.issuer);
  return (
    <button
      className={twMerge(
        "jumpu-card flex items-center gap-4 hover:bg-blue-50 px-4 py-3 rounded-lg",
        className,
      )}
      onClick={handleClick}
    >
      <CredentialImage
        image={certificate.credentialSubject.image}
        placeholderSrc={placeholderLogoMainUrl}
        alt=""
        width={60}
        height={40}
      />
      <span className="flex flex-col gap-2 items-start">
        <span className="text-sm">{getAnnotationPolicy(certificate).name}</span>
        <span className="text-xs text-gray-600">
          {_("CertificateSummary_IssuedBy", issuerName ?? certificate.issuer)}
        </span>
      </span>
    </button>
  );
}

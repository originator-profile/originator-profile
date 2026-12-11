import {
  type CaFilterType,
  FramesVerifiedCas,
  type OverlayIssuer,
  SupportedVerifiedCa,
  listCas,
} from "@originator-profile/extension-common";
import { useMemo } from "react";
import { ElementCaMarker } from "./ElementCaMarker";
import { FrameCaMarker } from "./FrameCaMarker";

type CaMapFragmentProps = {
  ca: SupportedVerifiedCa;
  activeCa: SupportedVerifiedCa | null;
  onClickCa: (ca: SupportedVerifiedCa) => void;
  issuers: OverlayIssuer[];
  page: boolean;
  frameId: number;
  filtered: boolean;
};

function CaMapFragment(props: CaMapFragmentProps) {
  const issuer = props.issuers.find(
    ({ id }) => id === props.ca.attestation.doc.issuer,
  );
  const active =
    props.ca.attestation.doc.credentialSubject.id ===
    props.activeCa?.attestation.doc.credentialSubject.id;
  if (props.page) {
    return (
      <ElementCaMarker
        ca={props.ca}
        active={active}
        onClickCa={props.onClickCa}
        issuer={issuer}
        filtered={props.filtered}
      />
    );
  }
  return (
    <FrameCaMarker
      ca={props.ca}
      active={active}
      onClickCa={props.onClickCa}
      issuer={issuer}
      frameId={props.frameId}
      filtered={props.filtered}
    />
  );
}

type Props = {
  framesCas: FramesVerifiedCas;
  activeCa: SupportedVerifiedCa | null;
  onClickCa: (ca: SupportedVerifiedCa) => void;
  issuers: OverlayIssuer[];
  filterType: CaFilterType;
};

export function CasMap(props: Props) {
  // フィルター対象のCA IDを取得
  const filteredCaIds = useMemo(
    () =>
      new Set(
        props.framesCas.flatMap((frameCas) =>
          listCas(frameCas.cas, props.filterType).map(
            (ca) => ca.attestation.doc.credentialSubject.id,
          ),
        ),
      ),
    [props.framesCas, props.filterType],
  );

  return (
    <>
      {props.framesCas.flatMap((frameCas) =>
        frameCas.cas.map((ca) => (
          <CaMapFragment
            key={`${frameCas.frameId}-${ca.attestation.doc.credentialSubject.id}`}
            ca={ca}
            activeCa={props.activeCa}
            onClickCa={props.onClickCa}
            issuers={props.issuers}
            page={frameCas.frameType === "outermost_frame"}
            frameId={frameCas.frameId}
            filtered={filteredCaIds.has(
              ca.attestation.doc.credentialSubject.id,
            )}
          />
        )),
      )}
    </>
  );
}

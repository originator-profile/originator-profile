import {
  type CaFilterType,
  FramesVerifiedCas,
  type OverlayIssuer,
  SupportedVerifiedCa,
  overlayWindowMessenger,
} from "@originator-profile/extension-common";
import { useEffect, useRef, useState } from "react";
import { useMount } from "react-use";
import { CasMap, ContentsArea } from "../components/overlay";

function Panel(props: { children?: React.ReactNode }) {
  const handleClick = (e: React.MouseEvent) => {
    if (e.target !== e.currentTarget) e.stopPropagation();
  };
  return (
    <div role="presentation" onClick={handleClick}>
      {props.children}
    </div>
  );
}

function App() {
  const [framesCas, setFramesCas] = useState<FramesVerifiedCas>([]);
  const [activeCa, setActiveCa] = useState<SupportedVerifiedCa | null>(null);
  const [issuers, setIssuers] = useState<OverlayIssuer[]>([]);
  const [filterType, setFilterType] = useState<CaFilterType>("All");
  const dialog = useRef<HTMLDialogElement>(null);

  const handleClose = () => dialog.current?.close();
  const handleOpen = () => dialog.current?.show();
  const handleKeyDown = (e: React.KeyboardEvent) =>
    e.key === "Escape" && handleClose();

  function handleTransitionEnd() {
    if (dialog.current?.open) return;
    overlayWindowMessenger.sendMessage("leave", null, window.parent);
  }

  useMount(() => {
    overlayWindowMessenger.sendMessage(
      "enter",
      { framesCas, activeCa, issuers },
      window.parent,
    );
  });

  useEffect(() => {
    const cleanupEnter = overlayWindowMessenger.onMessage(
      "enter",
      ({ data }) => {
        setFramesCas(data.framesCas);
        setActiveCa(data.activeCa);
        setIssuers(data.issuers);
        setFilterType(data.filterType ?? "All");
        handleOpen();
      },
    );

    const cleanupUpdateIssuers = overlayWindowMessenger.onMessage(
      "updateIssuers",
      ({ data }) => setIssuers(data.issuers),
    );

    const cleanupLeave = overlayWindowMessenger.onMessage("leave", () => {
      handleClose();
    });

    return () => {
      cleanupEnter();
      cleanupUpdateIssuers();
      cleanupLeave();
    };
  });

  async function handleClickCa(ca: SupportedVerifiedCa) {
    setActiveCa(ca);
    overlayWindowMessenger.sendMessage(
      "select",
      { activeCa: ca },
      window.parent,
    );
  }

  const pageCas =
    framesCas?.find((frameCas) => frameCas.frameType === "outermost_frame")
      ?.cas ?? [];

  // NOTE: dialog ロールが非対話的要素とみなされる
  // see https://github.com/jsx-eslint/eslint-plugin-jsx-a11y/issues/932
  return (
    /* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */
    <dialog
      className="block w-screen h-screen bg-transparent transition-opacity duration-300 ease-in-out opacity-0 open:opacity-100 z-[calc(infinity)] overflow-hidden"
      onClick={handleClose}
      onKeyDown={handleKeyDown}
      onTransitionEnd={handleTransitionEnd}
      ref={dialog}
    >
      <ContentsArea
        className="absolute top-0 left-0"
        contents={pageCas.flatMap((ca) => ca.attestation.doc.target)}
      />
      <Panel>
        <CasMap
          framesCas={framesCas}
          activeCa={activeCa}
          onClickCa={handleClickCa}
          issuers={issuers}
          filterType={filterType}
        />
      </Panel>
    </dialog>
  );
}

export default App;

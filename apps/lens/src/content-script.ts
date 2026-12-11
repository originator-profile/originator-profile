import { overlayExtensionMessenger } from "@originator-profile/extension-common";
import { setupOnce } from "@originator-profile/extension-common/content-script";
import { frameCasWindowMessenger } from "./components/frameCas/window-messenger";
import { Overlay } from "./components/overlay";
import { launcherMessenger } from "./launcher/protocol";
import { lensOverlayMessenger, type Highlight } from "./overlay/protocol";
import { lensOverlayWindowMessenger } from "./overlay/window-protocol";

setupOnce("content-script", () => {
  const overlay = new Overlay();
  let current: Highlight | undefined;

  const show = () => {
    if (!current) return;
    lensOverlayWindowMessenger.sendMessage(
      "showHighlight",
      current,
      overlay.window,
    );
  };

  lensOverlayMessenger.onMessage("showHighlight", ({ data }) => {
    current = data;
    overlay.activate();
    show();
  });

  overlayExtensionMessenger.onMessage("leave", () => {
    current = undefined;
    overlay.deactivate();
  });

  // NOTE: iframe は読み込みを終えてから強調を求める。activate 直後の送信は届かない
  lensOverlayWindowMessenger.onMessage("requestHighlight", show);

  frameCasWindowMessenger.onMessage("located", ({ data }) => {
    frameCasWindowMessenger.sendMessage("located", data, overlay.window);
  });

  // 検証される文書が表示されたことを知らせ、ランチャーアイコンを最後の結果に戻させる
  // NOTE: ブラウザは、プリレンダリングされた文書の有効化と bfcache からの復元でも
  // アイコンを既定に戻す。そのため、それぞれ表示されたときに知らせる
  const showDocument = () =>
    void launcherMessenger.sendMessage("documentShown", undefined);
  if (document.prerendering) {
    document.addEventListener("prerenderingchange", showDocument, {
      once: true,
    });
  } else {
    showDocument();
  }
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) showDocument();
  });

  frameCasWindowMessenger.onMessage("startLocate", () => {
    if (current?.kind !== "content") return;
    const { key, targets } = current;
    const frames = current.frames.filter(({ frameId }) => frameId !== 0);
    if (frames.length === 0) return;
    void lensOverlayMessenger.sendMessage(
      "locateTargets",
      frames.map(({ frameId, parentFrameId }) => ({
        frameId,
        parentFrameId,
        cas: [{ id: key, targets }],
      })),
    );
  });
});

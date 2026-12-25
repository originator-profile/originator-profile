import { readTabVerification } from "@originator-profile/extension-common";
import { setupBackground } from "@originator-profile/extension-common/background";
import { setupLauncher } from "./launcher/setup-launcher";
import { documentFramesOf } from "./overlay/frames";
import { lensOverlayMessenger } from "./overlay/protocol";
import { opensInPopup } from "./utils/opens-in-popup";

setupBackground({
  buildWarningUrl: (params) =>
    `${chrome.runtime.getURL("index.html")}#/warning?${params.toString()}`,
  // NOTE: サイドパネルに提示する Website Profile と CA の検証に必要な発信者だけを
  // 検証する。提示と関係のない発信者の不備で、提示するものまで失敗にしないため
  verificationScope: "presented",
});
setupLauncher();

if (opensInPopup()) {
  void chrome.action
    .setPopup({ popup: "index.html" })
    .catch((error: unknown) => {
      console.warn("Failed to set the popup:", error);
    });
}

// サブフレームでの位置の計測を、それぞれのフレームの content script に中継する
lensOverlayMessenger.onMessage("locateTargets", async ({ data, sender }) => {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return;
  const frames = documentFramesOf(await readTabVerification(tabId));
  for (const target of data) {
    void lensOverlayMessenger.sendMessage(
      "measureTargets",
      { target, frames },
      { tabId, frameId: target.frameId },
    );
  }
});

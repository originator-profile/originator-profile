import {
  activeTabMessenger,
  overlayExtensionMessenger,
} from "@originator-profile/extension-common";
import React from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router";
import App from "./App";
import "./style.css";
import { opensInPopup } from "./utils/opens-in-popup";
import { uiLocale } from "./utils/ui-locale";

document.documentElement.lang = uiLocale();

// サイドパネルが非表示になったとき、アクティブタブのオーバーレイを解除する。
// React のライフサイクルに依存せず、サイドパネルが存在する限り有効。
// NOTE: Firefox 147.0.4 では到達しない
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "hidden") return;
  // NOTE: ポップアップはページを覆うため、強調は閉じた後に見せる
  if (opensInPopup()) return;
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (tab?.id !== undefined) {
      void overlayExtensionMessenger.sendMessage("leave", null, tab.id);
    }
  } catch {
    // サイドパネル非表示時にタブ情報を取得できない場合は無視する
  }
});

// NOTE: Android 版 Firefox は target="_blank" のリンクを、URL の見えないポップアップの中に開く
if (opensInPopup()) {
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const anchor =
      event.target.closest<HTMLAnchorElement>('a[target="_blank"]');
    if (!anchor) return;
    event.preventDefault();
    void chrome.tabs.create({ url: anchor.href }).then(() => window.close());
  });
}

// Firefox: background 側にサイドバー起動を通知して
// sidebarAction.isOpen() ポーリングによる close 検知を行う。
if (chrome.sidebarAction) {
  void chrome.windows.getCurrent().then((win) => {
    if (win.id !== undefined) {
      void activeTabMessenger.sendMessage("firefoxSidebarOpened", {
        windowId: win.id,
      });
    }
  });
}

const init = () => {
  const root = document.getElementById("root");
  if (!root) return;
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <HashRouter>
        <App />
      </HashRouter>
    </React.StrictMode>,
  );
};

init();

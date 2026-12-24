// NOTE: Android 版 Firefox にはサイドパネルもサイドバーもない
export const opensInPopup = () => !chrome.sidePanel && !chrome.sidebarAction;

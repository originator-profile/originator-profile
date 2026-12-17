import { afterEach, describe, expect, test, vi } from "vitest";
import { documentSiteProfileKey, siteProfileKey } from "./store";
import { waitForTabSiteProfile } from "./tab-verification";
import type { SiteProfileEntry } from "./types";

// NOTE: メッセージングは拡張機能の中でしか読み込めない。待ち合わせでは使わない
vi.mock("./events", () => ({ verificationMessenger: {} }));

const origin = "https://www.example.org";

/** chrome.storage.session とトップレベル文書の所在の代役 */
function fakeChrome(top: { documentId: string; url: string }) {
  const storage = new Map<string, unknown>();
  const listeners = new Set<
    (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => void
  >();
  const navigationListeners = new Set<
    (details: { tabId: number; frameId: number }) => void
  >();
  /** ストアを読み出すたびに呼ばれる */
  let onGet = () => {};
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async (keys: string | string[]) => {
          onGet();
          return Object.fromEntries(
            [keys]
              .flat()
              .flatMap((k) => (storage.has(k) ? [[k, storage.get(k)]] : [])),
          );
        },
      },
      onChanged: {
        addListener: (listener: never) => listeners.add(listener),
        removeListener: (listener: never) => listeners.delete(listener),
      },
    },
    webNavigation: {
      getFrame: async () => ({ ...top }),
      onCommitted: {
        addListener: (listener: never) => navigationListeners.add(listener),
        removeListener: (listener: never) =>
          navigationListeners.delete(listener),
      },
    },
  });
  const set = (key: string, value: unknown) => {
    storage.set(key, value);
    for (const listener of listeners) {
      listener({ [key]: { newValue: value } }, "session");
    }
  };
  return {
    top,
    storage,
    set,
    setOnGet: (callback: () => void) => {
      onGet = callback;
    },
    /** 待ち合わせが変化の購読を始めるまで待つ */
    listening: () => vi.waitFor(() => expect(listeners.size).toBe(1)),
    /** トップレベル文書の入れ替わりを通知する */
    commit: () => {
      for (const listener of navigationListeners) {
        listener({ tabId: 1, frameId: 0 });
      }
    },
  };
}

const settled = (verifiedAt: string, fetchedBy?: string): SiteProfileEntry => ({
  state: "settled",
  origin,
  result: {
    status: false,
    securingResults: [],
    warnings: [],
    info: [],
    errors: [],
    verifiedAt,
    scope: [],
    inputRange: [],
  },
  ...(fetchedBy && { fetchedBy }),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("waitForTabSiteProfile", () => {
  test("トップレベル文書だけに用いる結果を、オリジンの結果より優先する", async () => {
    const fake = fakeChrome({ documentId: "a", url: `${origin}/` });
    const waiting = waitForTabSiteProfile(1);
    await fake.listening();
    fake.storage.set(siteProfileKey(origin), settled("2"));
    fake.set(documentSiteProfileKey("a"), settled("1", "a"));

    await expect(waiting).resolves.toMatchObject({ fetchedBy: "a" });
  });

  test("同じオリジンの別の文書に入れ替わったら、前の文書だけに用いる結果は使わない", async () => {
    const fake = fakeChrome({ documentId: "a", url: `${origin}/` });
    const waiting = waitForTabSiteProfile(1);
    await fake.listening();
    fake.top.documentId = "b";
    fake.set(documentSiteProfileKey("a"), settled("1", "a"));
    fake.set(siteProfileKey(origin), settled("2"));

    await expect(waiting).resolves.toMatchObject({
      result: { verifiedAt: "2" },
    });
  });

  test("別のオリジンの文書に入れ替わっても、待ち始めた文書の結果を待つ", async () => {
    const fake = fakeChrome({ documentId: "a", url: `${origin}/` });
    const waiting = waitForTabSiteProfile(1);
    await fake.listening();
    Object.assign(fake.top, {
      documentId: "b",
      url: "https://other.example.com/",
    });
    fake.set(documentSiteProfileKey("a"), settled("1", "a"));

    await expect(waiting).resolves.toMatchObject({ fetchedBy: "a" });
  });

  test("読み出すあいだに同じオリジンの別の文書に入れ替わったら、入れ替わった文書について読み直す", async () => {
    const fake = fakeChrome({ documentId: "a", url: `${origin}/` });
    fake.storage.set(documentSiteProfileKey("a"), settled("1", "a"));
    fake.storage.set(siteProfileKey(origin), settled("2"));
    fake.setOnGet(() => {
      fake.top.documentId = "b";
    });

    await expect(waitForTabSiteProfile(1)).resolves.toMatchObject({
      result: { verifiedAt: "2" },
    });
  });

  test("結果の書き込みがなくても、トップレベル文書が入れ替わったら読み直す", async () => {
    const fake = fakeChrome({ documentId: "a", url: `${origin}/` });
    const waiting = waitForTabSiteProfile(1, 1_000);
    await fake.listening();
    fake.storage.set(documentSiteProfileKey("b"), settled("1", "b"));
    fake.top.documentId = "b";
    fake.commit();

    await expect(waiting).resolves.toMatchObject({ fetchedBy: "b" });
  });
});

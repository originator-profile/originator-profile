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
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async (keys: string | string[]) =>
          Object.fromEntries(
            [keys]
              .flat()
              .flatMap((k) => (storage.has(k) ? [[k, storage.get(k)]] : [])),
          ),
      },
      onChanged: {
        addListener: (listener: never) => listeners.add(listener),
        removeListener: (listener: never) => listeners.delete(listener),
      },
    },
    webNavigation: {
      getFrame: async () => ({ ...top }),
    },
  });
  const set = (key: string, value: unknown) => {
    storage.set(key, value);
    for (const listener of listeners) {
      listener({ [key]: { newValue: value } }, "session");
    }
  };
  return { top, set };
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
    fake.set(documentSiteProfileKey("a"), settled("1", "a"));

    await expect(waiting).resolves.toMatchObject({ fetchedBy: "a" });
  });

  test("同じオリジンの別の文書に入れ替わったら、前の文書だけに用いる結果は使わない", async () => {
    const fake = fakeChrome({ documentId: "a", url: `${origin}/` });
    const waiting = waitForTabSiteProfile(1);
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
    Object.assign(fake.top, {
      documentId: "b",
      url: "https://other.example.com/",
    });
    fake.set(documentSiteProfileKey("a"), settled("1", "a"));

    await expect(waiting).resolves.toMatchObject({ fetchedBy: "a" });
  });
});

// @vitest-environment happy-dom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { defineWindowMessaging, extensionBaseUrl } from "./window-messaging";

type ProtocolMap = { located(message: string): void };

beforeAll(() => {
  // NOTE: happy-dom の postMessage は isTrusted を立てない
  Object.defineProperty(Event.prototype, "isTrusted", { get: () => true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 届いたメッセージを集める */
function collect(
  messenger: ReturnType<typeof defineWindowMessaging<ProtocolMap>>,
) {
  const received: string[] = [];
  messenger.onMessage("located", ({ data }) => received.push(data));
  return received;
}

/** postMessage は非同期に届くので、送ったあとで待つ */
const flush = () =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, 10);
  });

test("同じ名前空間で送ったメッセージだけを受け取る", async () => {
  const inspector = defineWindowMessaging<ProtocolMap>(
    "chrome-extension://inspector/",
  );
  const lens = defineWindowMessaging<ProtocolMap>("chrome-extension://lens/");
  const inspectorReceived = collect(inspector);
  const lensReceived = collect(lens);

  inspector.sendMessage("located", "from inspector", window);
  lens.sendMessage("located", "from lens", window);
  await flush();

  expect(inspectorReceived).toEqual(["from inspector"]);
  expect(lensReceived).toEqual(["from lens"]);
});

test("名前空間のないメッセンジャーとも区別する", async () => {
  const plain = defineWindowMessaging<ProtocolMap>();
  const namespaced = defineWindowMessaging<ProtocolMap>(
    "chrome-extension://lens/",
  );
  const plainReceived = collect(plain);
  const namespacedReceived = collect(namespaced);

  plain.sendMessage("located", "plain", window);
  namespaced.sendMessage("located", "namespaced", window);
  await flush();

  expect(plainReceived).toEqual(["plain"]);
  expect(namespacedReceived).toEqual(["namespaced"]);
});

test("拡張機能の API とスクリプトの URL から同じベース URL を求める", () => {
  const script = document.createElement("script");
  script.src = "chrome-extension://abcdef/content-script/iframe.js";
  vi.spyOn(document, "currentScript", "get").mockReturnValue(script);
  const fromScript = extensionBaseUrl();

  vi.stubGlobal("chrome", {
    runtime: {
      id: "abcdef",
      getURL: (path: string) => `chrome-extension://abcdef/${path}`,
    },
  });
  const fromApi = extensionBaseUrl();

  expect(fromScript).toBe("chrome-extension://abcdef/");
  expect(fromApi).toBe(fromScript);
});

test("スクリプトの評価中でなければベース URL を求められない", () => {
  vi.spyOn(document, "currentScript", "get").mockReturnValue(null);
  expect(() => extensionBaseUrl()).toThrowError();
});

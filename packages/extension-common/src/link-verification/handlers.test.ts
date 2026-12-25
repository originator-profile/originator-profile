import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createLinkVerificationHandlers } from "./handlers";
import {
  navigationStartedAt,
  newTabMatcher,
  pendingOpIdVerification,
  verificationCache,
  verificationResults,
} from "./state";
import { getVerificationResult } from "./verification";

// NOTE: 拡張機能の外では読み込めない webextension-polyfill に依存する
vi.mock("./verification", () => ({ getVerificationResult: vi.fn() }));

const SOURCE_TAB = 1;
const NEW_TAB = 2;
const FRAME = 10;
const context = (id: string) => ({ expectedOperator: { id } });

const getTab = vi.fn();
const handlers = createLinkVerificationHandlers(() => "warning");

beforeEach(() => {
  vi.useFakeTimers();
  getTab.mockResolvedValue({ status: "loading" });
  vi.mocked(getVerificationResult).mockResolvedValue({ status: "matched" });
  vi.stubGlobal("chrome", {
    runtime: { getURL: () => "chrome-extension://id/" },
    storage: { session: { set: vi.fn().mockResolvedValue(undefined) } },
    tabs: { get: getTab },
  });
});

afterEach(() => {
  for (const tabId of [SOURCE_TAB, NEW_TAB]) {
    pendingOpIdVerification.delete(tabId);
    verificationResults.delete(tabId);
    verificationCache.delete(tabId);
    newTabMatcher.forget(tabId);
    navigationStartedAt.delete(tabId);
  }
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const click = (id: string, frameId = FRAME, occurredAt = Date.now()) => {
  handlers.handleAdClicked({
    tabId: SOURCE_TAB,
    frameId,
    context: context(id),
    sourceUrl: "https://media.example.com/",
    occurredAt,
  });
};

const startNavigation = () =>
  handlers.handleNavigationStarted(SOURCE_TAB, Date.now());

const open = (frameId = FRAME) => {
  handlers.handleTabOpened({
    tabId: SOURCE_TAB,
    frameId,
    newTabId: NEW_TAB,
  });
};

const pendingId = (tabId: number) =>
  pendingOpIdVerification.get(tabId)?.expectedOperator.id;

describe("広告クリックの検証情報を紐付けるタブ", () => {
  test("新規タブが開かなければ、元タブに紐付ける", () => {
    click("dns:a.example.com");
    expect(pendingId(SOURCE_TAB)).toBe("dns:a.example.com");
    expect(pendingOpIdVerification.get(SOURCE_TAB)?.isNewTab).toBeUndefined();
  });

  test.each([
    ["クリックの通知が先", () => (click("dns:a.example.com"), open())],
    ["新規タブの通知が先", () => (open(), click("dns:a.example.com"))],
  ])("新規タブが開いたら、新規タブにも渡す (%s)", (_, act) => {
    act();
    expect(pendingOpIdVerification.get(SOURCE_TAB)).toMatchObject({
      expectedOperator: { id: "dns:a.example.com" },
      openedNewTab: true,
    });
    expect(pendingOpIdVerification.get(NEW_TAB)).toEqual({
      expectedOperator: { id: "dns:a.example.com" },
      source: undefined,
      sourceUrl: "https://media.example.com/",
      isNewTab: true,
    });
  });

  test("広告のないフレームから開いた新規タブには紐付けない", () => {
    click("dns:a.example.com");
    open(0);
    expect(pendingId(NEW_TAB)).toBeUndefined();
    expect(pendingId(SOURCE_TAB)).toBe("dns:a.example.com");
  });

  test("元タブに別の広告のクリックが紐付いていれば残す", () => {
    click("dns:a.example.com");
    vi.advanceTimersByTime(10);
    click("dns:b.example.com", FRAME + 1);
    open();
    expect(pendingId(NEW_TAB)).toBe("dns:a.example.com");
    expect(pendingId(SOURCE_TAB)).toBe("dns:b.example.com");
  });
});

describe("元タブの遷移の開始", () => {
  test("クリックの直後なら、検証情報を保つ", () => {
    click("dns:a.example.com");
    vi.advanceTimersByTime(100);
    startNavigation();
    // 遷移先が時間をかけて転送しても保つ
    vi.advanceTimersByTime(60_000);
    startNavigation();
    expect(pendingId(SOURCE_TAB)).toBe("dns:a.example.com");
  });

  test("クリックから時間が経っていれば、検証情報を捨てる", () => {
    click("dns:a.example.com");
    vi.advanceTimersByTime(60_000);
    startNavigation();
    expect(pendingId(SOURCE_TAB)).toBeUndefined();
  });

  test.each([
    ["クリックの通知が先", () => (click("dns:a.example.com"), open())],
    ["新規タブの通知が先", () => (open(), click("dns:a.example.com"))],
  ])("新規タブも開いたクリックの直後なら、元タブも検証する (%s)", (_, act) => {
    act();
    vi.advanceTimersByTime(100);
    startNavigation();
    expect(pendingOpIdVerification.get(SOURCE_TAB)).toEqual({
      expectedOperator: { id: "dns:a.example.com" },
      sourceUrl: "https://media.example.com/",
    });
  });

  test("新規タブも開いたクリックから時間が経っていれば、元タブは検証しない", () => {
    click("dns:a.example.com");
    open();
    vi.advanceTimersByTime(2_000);
    startNavigation();
    expect(pendingId(SOURCE_TAB)).toBeUndefined();
    expect(pendingId(NEW_TAB)).toBe("dns:a.example.com");
  });

  test("クリックの通知より先に始まった遷移も、確定したら検証する", () => {
    const occurredAt = Date.now();
    vi.advanceTimersByTime(10);
    open();
    startNavigation();
    vi.advanceTimersByTime(10);
    click("dns:a.example.com", FRAME, occurredAt);
    handlers.handleNavigationCommitted(SOURCE_TAB);
    expect(
      pendingOpIdVerification.get(SOURCE_TAB)?.openedNewTab,
    ).toBeUndefined();
    expect(pendingId(SOURCE_TAB)).toBe("dns:a.example.com");
  });

  test.each([
    ["クリックの通知が先", () => (click("dns:a.example.com"), open())],
    ["新規タブの通知が先", () => (open(), click("dns:a.example.com"))],
  ])("クリックより先に始まった遷移は検証しない (%s)", (_, act) => {
    startNavigation();
    vi.advanceTimersByTime(500);
    act();
    handlers.handleNavigationCommitted(SOURCE_TAB);
    expect(pendingId(SOURCE_TAB)).toBeUndefined();
    expect(pendingId(NEW_TAB)).toBe("dns:a.example.com");
  });

  test("別の遷移の途中でも、クリックの後に始まった遷移は検証する", () => {
    startNavigation();
    vi.advanceTimersByTime(500);
    click("dns:a.example.com");
    open();
    vi.advanceTimersByTime(10);
    startNavigation();
    handlers.handleNavigationCommitted(SOURCE_TAB);
    expect(pendingId(SOURCE_TAB)).toBe("dns:a.example.com");
  });
});

describe("既に読み込みを終えた新規タブ", () => {
  test("直ちに検証する", async () => {
    getTab.mockResolvedValue({
      status: "complete",
      url: "https://advertiser.example.com/",
    });
    open();
    click("dns:a.example.com");
    await vi.waitFor(() =>
      expect(getVerificationResult).toHaveBeenCalledWith(
        NEW_TAB,
        expect.objectContaining(context("dns:a.example.com")),
      ),
    );
  });

  test("遷移を始める前の about:blank は検証しない", async () => {
    getTab.mockResolvedValue({ status: "complete", url: "about:blank" });
    click("dns:a.example.com");
    open();
    await vi.advanceTimersByTimeAsync(100);
    expect(getVerificationResult).not.toHaveBeenCalled();
    expect(pendingId(NEW_TAB)).toBe("dns:a.example.com");
  });
});

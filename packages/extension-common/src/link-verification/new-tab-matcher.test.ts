import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NewTabMatcher } from "./new-tab-matcher";

const TAB = 1;
const FRAME_A = 10;
const FRAME_B = 20;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("NewTabMatcher", () => {
  test("クリックの通知が先に届いても、新規タブと対応付ける", () => {
    const matcher = new NewTabMatcher<string>();
    expect(matcher.clicked(TAB, FRAME_A, "a")).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(matcher.opened(TAB, FRAME_A, 2)).toBe("a");
  });

  test("新規タブの通知が先に届いても、クリックと対応付ける", () => {
    const matcher = new NewTabMatcher<string>();
    expect(matcher.opened(TAB, FRAME_A, 2)).toBeUndefined();
    vi.advanceTimersByTime(100);
    expect(matcher.clicked(TAB, FRAME_A, "a")).toEqual([2]);
  });

  test("別のフレームの広告を続けて開いても、取り違えない", () => {
    const matcher = new NewTabMatcher<string>();
    matcher.clicked(TAB, FRAME_A, "a");
    matcher.clicked(TAB, FRAME_B, "b");
    expect(matcher.opened(TAB, FRAME_B, 3)).toBe("b");
    expect(matcher.opened(TAB, FRAME_A, 2)).toBe("a");

    matcher.opened(TAB, FRAME_A, 4);
    matcher.opened(TAB, FRAME_B, 5);
    expect(matcher.clicked(TAB, FRAME_B, "b")).toEqual([5]);
    expect(matcher.clicked(TAB, FRAME_A, "a")).toEqual([4]);
  });

  test("ひとつのクリックで複数の新規タブが開いたら、すべてと対応付ける", () => {
    const matcher = new NewTabMatcher<string>();
    matcher.opened(TAB, FRAME_A, 2);
    matcher.opened(TAB, FRAME_A, 3);
    expect(matcher.clicked(TAB, FRAME_A, "a")).toEqual([2, 3]);
  });

  test("新規タブと対応付けたクリックを、後から開いた新規タブに使わない", () => {
    const matcher = new NewTabMatcher<string>();
    matcher.clicked(TAB, FRAME_A, "a");
    expect(matcher.opened(TAB, FRAME_A, 2)).toBe("a");
    expect(matcher.opened(TAB, FRAME_A, 3)).toBeUndefined();
  });

  test("広告のないフレームから開いた新規タブには対応付けない", () => {
    const matcher = new NewTabMatcher<string>();
    matcher.clicked(TAB, FRAME_A, "a");
    expect(matcher.opened(TAB, 0, 2)).toBeUndefined();
    expect(matcher.opened(TAB, FRAME_A, 3)).toBe("a");
  });

  test("時間が経ったものどうしは対応付けない", () => {
    const matcher = new NewTabMatcher<string>();
    matcher.clicked(TAB, FRAME_A, "a");
    vi.advanceTimersByTime(10_001);
    expect(matcher.opened(TAB, FRAME_A, 2)).toBeUndefined();
    vi.advanceTimersByTime(1_001);
    expect(matcher.clicked(TAB, FRAME_A, "b")).toEqual([]);
  });

  test("forget したタブのものは対応付けない", () => {
    const matcher = new NewTabMatcher<string>();
    matcher.clicked(TAB, FRAME_A, "a");
    matcher.opened(TAB, FRAME_B, 2);
    matcher.forget(TAB);
    expect(matcher.opened(TAB, FRAME_A, 3)).toBeUndefined();
    expect(matcher.clicked(TAB, FRAME_B, "b")).toEqual([]);
  });
});

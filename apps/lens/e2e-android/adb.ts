import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";

export const adb = (...args: string[]): Buffer =>
  execFileSync("adb", args, { timeout: 60_000 });

/** 実行のたびに変わるシステムの表示を固定する */
export function fixSystemUi(): void {
  adb("shell", "settings", "put", "global", "hide_error_dialogs", "1");
  // NOTE: hide_error_dialogs は構成が変わるまで効かない
  for (const night of ["yes", "no"]) {
    adb("shell", "cmd", "uimode", "night", night);
  }
  adb(
    ...["shell", "cmd", "statusbar", "send-disable-flag"],
    ...["clock", "notification-icons", "system-icons"],
  );
}

type Point = { x: number; y: number };

/** ラベルが一致する要素のうち、最も後ろにあるものの中心 */
function find(label: RegExp): Point | undefined {
  adb("shell", "uiautomator", "dump", "/sdcard/ui.xml");
  const xml = String(adb("shell", "cat", "/sdcard/ui.xml"));
  const node = xml
    .match(/<node [^>]*>/g)
    ?.findLast((node) =>
      [...node.matchAll(/ (?:text|content-desc)="([^"]*)"/g)].some(
        ([, value]) => label.test(value ?? ""),
      ),
    );
  const bounds = node?.match(/ bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  if (!bounds) return;
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = bounds.slice(1).map(Number);
  return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
}

export async function waitFor(label: RegExp): Promise<Point> {
  let point: Point | undefined;
  await expect(() => {
    point = find(label);
    expect(point, String(label)).toBeDefined();
  }).toPass({ timeout: 30_000 });
  return point as Point;
}

export async function tap(label: RegExp): Promise<void> {
  const { x, y } = await waitFor(label);
  adb("shell", "input", "tap", String(x), String(y));
}

export const capture = (): Buffer => adb("exec-out", "screencap", "-p");

/** 続けて撮った 2 枚が一致するまで撮り直す */
export async function screenshot(): Promise<Buffer> {
  let current = capture();
  await expect(() => {
    const previous = current;
    current = capture();
    expect(current.equals(previous)).toBe(true);
  }).toPass({ intervals: [1_000], timeout: 30_000 });
  return current;
}

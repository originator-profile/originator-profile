import { describe, expect, test } from "vitest";
import { isInFencedFrame, withFrameType } from "./frames";

describe("withFrameType", () => {
  test("frameType と documentLifecycle を返さないブラウザでは親フレームの有無から補う", () => {
    expect(withFrameType({ parentFrameId: -1 })).toMatchObject({
      frameType: "outermost_frame",
      documentLifecycle: "active",
    });
    expect(withFrameType({ parentFrameId: 0 })).toMatchObject({
      frameType: "sub_frame",
      documentLifecycle: "active",
    });
  });

  test("返された frameType と documentLifecycle はそのまま使う", () => {
    expect(
      withFrameType({
        parentFrameId: -1,
        frameType: "outermost_frame",
        documentLifecycle: "prerender",
      }),
    ).toMatchObject({
      frameType: "outermost_frame",
      documentLifecycle: "prerender",
    });
  });
});

describe("isInFencedFrame", () => {
  const frames = [
    { frameId: 0, parentFrameId: -1, frameType: "outermost_frame" },
    { frameId: 1, parentFrameId: 0, frameType: "sub_frame" },
    { frameId: 2, parentFrameId: 0, frameType: "fenced_frame" },
    { frameId: 3, parentFrameId: 2, frameType: "sub_frame" },
    { frameId: 4, parentFrameId: 3, frameType: "sub_frame" },
  ] as const;

  test("fenced frame の文書と、その子孫を含む", () => {
    expect(isInFencedFrame(frames[2], [...frames])).toBe(true);
    expect(isInFencedFrame(frames[3], [...frames])).toBe(true);
    expect(isInFencedFrame(frames[4], [...frames])).toBe(true);
  });

  test("fenced frame の外の文書は含まない", () => {
    expect(isInFencedFrame(frames[0], [...frames])).toBe(false);
    expect(isInFencedFrame(frames[1], [...frames])).toBe(false);
  });

  test("親子関係が循環していても止まる", () => {
    const loop = [
      { frameId: 1, parentFrameId: 2, frameType: "sub_frame" },
      { frameId: 2, parentFrameId: 1, frameType: "sub_frame" },
    ] as const;
    expect(isInFencedFrame(loop[0], [...loop])).toBe(false);
  });
});

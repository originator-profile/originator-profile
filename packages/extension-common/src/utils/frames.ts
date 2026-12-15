type FrameDetails = {
  parentFrameId: number;
  frameType?: chrome.extensionTypes.FrameType;
  documentLifecycle?: chrome.extensionTypes.DocumentLifecycle;
};

/**
 * webNavigation が返すフレームの frameType と documentLifecycle を補う
 *
 * NOTE: Firefox は frameType と documentLifecycle を返さない。Firefox には
 * fenced frame とプリレンダリングがないため、親フレームの有無から frameType を
 * 補い、documentLifecycle は active とみなす
 */
export const withFrameType = <T extends FrameDetails>(
  frame: T,
): T & Required<Pick<FrameDetails, "frameType" | "documentLifecycle">> => ({
  ...frame,
  frameType:
    frame.frameType ??
    (frame.parentFrameId === -1 ? "outermost_frame" : "sub_frame"),
  documentLifecycle: frame.documentLifecycle ?? "active",
});

/** タブのフレームを、frameType と documentLifecycle を補って得る */
export async function getAllFrames(tabId: number) {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? [];
  return frames.map(withFrameType);
}

/** フレームを、frameType と documentLifecycle を補って得る */
export async function getFrame(details: chrome.webNavigation.GetFrameDetails) {
  const frame = await chrome.webNavigation.getFrame(details);
  return frame && withFrameType(frame);
}

/** 祖先をたどるのに用いるフレームの情報 */
type FrameNode = {
  frameId: number;
  parentFrameId: number;
  frameType?: chrome.extensionTypes.FrameType;
};

/**
 * fenced frame の中の文書か。fenced frame の文書そのものと、その子孫を含む
 *
 * NOTE: fenced frame の中の iframe の frameType は sub_frame になるため、
 * 祖先までたどって判定する
 * @param frame 判定する文書のフレーム
 * @param frames 同じタブのフレーム。祖先をたどるのに用いる
 */
export function isInFencedFrame(frame: FrameNode, frames: FrameNode[]) {
  const byId = new Map(frames.map((f) => [f.frameId, f]));
  let current: FrameNode | undefined = frame;
  // NOTE: 親子関係が循環していても止まるよう、たどる回数をフレームの数で抑える
  for (let i = 0; current && i <= frames.length; i++) {
    if (current.frameType === "fenced_frame") return true;
    current = byId.get(current.parentFrameId);
  }
  return false;
}

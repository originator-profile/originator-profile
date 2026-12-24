/** 新規タブが開いてからクリックの通知が届くまでの猶予（ミリ秒） */
const TAB_BEFORE_CLICK_MS = 1_000;

/** クリックの通知が届いてから、その遷移が始まるまでの猶予（ミリ秒） */
export const CLICK_EFFECT_MS = 10_000;

type Timed<T> = { value: T; at: number };

const within = (at: number, limit: number) => Date.now() - at <= limit;

/**
 * 広告リンクのクリックと、そのリンクが開いた新規タブを対応付ける
 *
 * クリックの通知と新規タブが開いた通知は、どちらが先に届くかがブラウザーとリンクの
 * 書き方で変わる。先に届いた方を覚えておき、後から届いた方と組にする。クリックと
 * タブは、同じタブの同じフレームのものどうしだけを組にする。
 *
 * NOTE: 覚えておくのは短いあいだだけなので、永続化しない
 */
export class NewTabMatcher<Click> {
  #clicks = new Map<number, Map<number, Timed<Click>>>();
  #newTabs = new Map<number, Map<number, Timed<number>[]>>();

  /**
   * クリックの通知を受ける
   * @returns このクリックが先に開いていた新規タブ。なければ undefined
   */
  clicked(tabId: number, frameId: number, click: Click): number | undefined {
    const newTabs = this.#newTabs.get(tabId)?.get(frameId) ?? [];
    this.#newTabs.get(tabId)?.delete(frameId);
    const newTab = newTabs.find(({ at }) => within(at, TAB_BEFORE_CLICK_MS));
    if (newTab) return newTab.value;

    const clicks = this.#clicks.get(tabId) ?? new Map<number, Timed<Click>>();
    this.#clicks.set(
      tabId,
      clicks.set(frameId, { value: click, at: Date.now() }),
    );
    return undefined;
  }

  /**
   * 新規タブが開いた通知を受ける
   * @returns この新規タブを開いたクリック。なければ undefined
   */
  opened(tabId: number, frameId: number, newTabId: number): Click | undefined {
    const click = this.#clicks.get(tabId)?.get(frameId);
    this.#clicks.get(tabId)?.delete(frameId);
    if (click && within(click.at, CLICK_EFFECT_MS)) return click.value;

    const frames =
      this.#newTabs.get(tabId) ?? new Map<number, Timed<number>[]>();
    const newTabs = (frames.get(frameId) ?? []).filter(({ at }) =>
      within(at, TAB_BEFORE_CLICK_MS),
    );
    newTabs.push({ value: newTabId, at: Date.now() });
    this.#newTabs.set(tabId, frames.set(frameId, newTabs));
    return undefined;
  }

  /** タブの文書が入れ替わったか、タブが閉じたので、覚えていたものを忘れる */
  forget(tabId: number) {
    this.#clicks.delete(tabId);
    this.#newTabs.delete(tabId);
  }
}

import { JSDOM } from "jsdom";
import { HtmlFetchFailed, UrlInvalid } from "../errors.js";

/** URL としてパースできないケースや URL path が "" や "/" のケースでの変換処理 */
export function transformEndpoint(endpoint: string): string {
  // NOTE: URL パースできないケース … 特別に "https://" + endpoint と解釈 (#1240)
  if (!URL.canParse(endpoint)) {
    endpoint = `https://${endpoint}`;
  }

  // NOTE: URL path が "" や "/" のケース … 特別に "/.well-known/sp.json" と解釈 (#1240)
  if (new URL(endpoint).origin === endpoint.replace(/[/]$/, "")) {
    endpoint = new URL("/.well-known/sp.json", endpoint).href;
  }

  return endpoint;
}

export async function prepareHtml(url: string) {
  if (!URL.canParse(url)) return new UrlInvalid(url);
  const contentUrl = transformEndpoint(url);
  try {
    const res = await fetch(contentUrl);
    if (!res.ok) {
      return new HtmlFetchFailed(
        `HTTP ${res.status}: ${res.statusText}`,
        res.status,
      );
    }
    return await res.text();
  } catch (e) {
    return new HtmlFetchFailed(
      e instanceof Error ? e.message : String(e),
      undefined,
      { cause: e },
    );
  }
}

/**
 * 検証に用いる HTML を用意する
 */
export async function loadHtml(url: string, html?: string) {
  if (!URL.canParse(url)) return new UrlInvalid(url);
  return html ?? (await prepareHtml(url));
}

/**
 * 検証用 HTML から Document を構築する。
 */
export function buildVerificationDocument(html: string, url: string): Document {
  const dom = new JSDOM(html, { url });
  const doc = dom.window.document;

  for (const el of doc.querySelectorAll("[src]")) {
    const src = el.getAttribute("src");
    if (!src) continue;
    try {
      el.setAttribute("src", new URL(src, url).toString());
    } catch {
      // src が URL として不正な場合は書き換えをスキップし、検証全体を止めない
    }
  }
  return doc;
}

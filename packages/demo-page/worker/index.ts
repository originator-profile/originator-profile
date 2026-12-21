// Cloudflare Worker script
// - ブラウザの言語やアクセスしたページの言語によって、日本語/英語のページへリダイレクトする
// - ケースページのために、オリジンごとに Site Profile の応答を切り替え、改ざんしたページを返す
import { parse } from "accept-language-parser";

const LANGS = ["en", "ja"] as const;
type Lang = (typeof LANGS)[number];

function detectLangFromRequest(request: Request): Lang | null {
  const referer = request.headers.get("Referer") ?? "";
  const path = new URL(request.url).pathname;
  const sources = [path, referer];

  for (const src of sources) {
    if (!src) continue;
    if (src.includes("/en")) return "en";
    if (src.includes("/ja")) return "ja";
  }

  return null;
}

function parseAcceptLanguage(header = ""): Lang {
  const parsed = parse(header);

  for (const { code } of parsed) {
    if (LANGS.includes(code as Lang)) {
      return code as Lang;
    }
  }

  return "en";
}

/**
 * オリジンごとの Site Profile の状態
 *
 * 同じページを Site Profile の状態だけ変えて見せるため、ホスト名の先頭のラベル
 * (例: demo-sp-none.exp.originator-profile.org) で振り分ける。
 */
export type SiteProfileMode = "valid" | "none" | "invalid" | "error";

interface Env {
  ASSETS: Fetcher;
  /**
   * Site Profile の状態の指定。ホスト名による振り分けより優先する
   *
   * NOTE: ローカルではオリジンをポートで分けるため、起動スクリプト
   * (serve-cases.ts) が wrangler dev のインスタンスごとに渡す
   */
  SITE_PROFILE_MODE?: SiteProfileMode;
}

function siteProfileModeOf(url: URL, env: Env): SiteProfileMode {
  if (env.SITE_PROFILE_MODE) return env.SITE_PROFILE_MODE;
  const [label = ""] = url.hostname.split(".");
  switch (label) {
    case "demo-sp-none":
      return "none";
    case "demo-sp-invalid":
      return "invalid";
    case "demo-sp-error":
      return "error";
    default:
      return "valid";
  }
}

function siteProfileResponseOf(mode: SiteProfileMode): Response | undefined {
  switch (mode) {
    case "none":
      return new Response("Not Found", { status: 404 });
    case "error":
      return new Response("Internal Server Error", { status: 500 });
    default:
      // NOTE: "invalid" でも同じ Site Profile を返す。このオリジンは allowedOrigin
      // に含まれないため、Site Profile の検証に失敗する
      return undefined;
  }
}

const TAMPERED_PATH = /^(.+)-tampered(?:\.html)?$/;

function tamperedPathOf(path: string): string {
  return path.replace(/(?:\.html)?$/, "-tampered.html");
}

/**
 * 改ざんしたページ
 *
 * `<page>-tampered.html` に `<page>` の `[data-demo-tamper]` を書き換えて返す。
 * 要素の本文は属性値に、iframe は src を改ざんしたページに差し替える。
 * CA の target の integrity が一致しなくなり、CA の検証に失敗する。
 */
async function tamper(
  request: Request,
  env: Env,
  originalPath: string,
): Promise<Response> {
  const original = new URL(request.url);
  // NOTE: 静的アセットは .html つきのパスを拡張子なしのパスへリダイレクトする
  // ため、拡張子なしのパスで取り出す
  original.pathname = originalPath;
  const response = await env.ASSETS.fetch(new Request(original, request));
  if (!response.ok) return response;

  return new HTMLRewriter()
    .on("[data-demo-tamper]", {
      element(element) {
        if (element.tagName === "iframe") {
          const src = element.getAttribute("src");
          if (src) element.setAttribute("src", tamperedPathOf(src));
        } else {
          element.setInnerContent(
            element.getAttribute("data-demo-tamper") ?? "",
          );
        }
      },
    })
    .transform(response);
}

/** 言語ごとの入口へのリダイレクト */
function redirectToEntry(request: Request, mode: SiteProfileMode): Response {
  const contextLang = detectLangFromRequest(request);
  const headerLang = parseAcceptLanguage(
    request.headers.get("Accept-Language") ?? "",
  );
  const lang = contextLang ?? headerLang;
  // Site Profile の状態を変えたオリジンは、ケース一覧を入口にする
  const path = mode === "valid" ? `/${lang}/` : `/${lang}/cases/`;
  return new Response(null, { status: 302, headers: { Location: path } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const siteProfileMode = siteProfileModeOf(url, env);

    if (url.pathname === "/" || url.pathname === "/index.html") {
      return redirectToEntry(request, siteProfileMode);
    }

    if (url.pathname === "/.well-known/sp.json") {
      const siteProfileResponse = siteProfileResponseOf(siteProfileMode);
      if (siteProfileResponse) return siteProfileResponse;
    }

    const tamperedMatch = url.pathname.match(TAMPERED_PATH);
    if (tamperedMatch?.[1]) return tamper(request, env, tamperedMatch[1]);

    const response = await env.ASSETS.fetch(request);
    if (response.headers.get("Content-Type")?.startsWith("image/")) {
      const headers = new Headers(response.headers);
      headers.set("Access-Control-Allow-Origin", "*");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    return response;
  },
};

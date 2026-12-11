import type { ExternalResourceTarget } from "@originator-profile/model";
import { createIntegrityMetadataSet, IntegrityMetadataSet } from "websri";
import { CaClientError, CaClientErrorCode } from "../errors.ts";
import type { ExtractedTarget } from "./html.ts";

export const EXTERNAL_RESOURCE_TARGET = "ExternalResourceTargetIntegrity";
export const STATIC_ORIGIN = "https://relative.invalid";
const FETCH_TIMEOUT_MS = 30_000;
export type ReadResource = (url: string) => Promise<ArrayBuffer>;

export const assertValidResourceResponse = (
  url: string,
  response: Response,
): void => {
  if (!response.ok) {
    throw new CaClientError(`Cannot fetch ${url}: HTTP ${response.status}`, {
      code: CaClientErrorCode.Http,
      status: response.status,
    });
  }
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (
    contentType.startsWith("text/html") ||
    contentType.startsWith("application/xhtml+xml")
  ) {
    throw new CaClientError(
      `Cannot fetch ${url}: unexpected Content-Type ${contentType}`,
      { code: CaClientErrorCode.Http, status: response.status },
    );
  }
};

export const fetchResource: ReadResource = async (src) => {
  const url = new URL(src);
  if (!["https:", "http:", "data:"].includes(url.protocol)) {
    throw new CaClientError(`Unsupported external resource URL: ${src}`, {
      code: CaClientErrorCode.Validation,
    });
  }
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    throw new CaClientError(
      `Cannot fetch ${url}: ${error instanceof Error ? error.message : String(error)}`,
      { code: CaClientErrorCode.Http, cause: error },
    );
  }
  assertValidResourceResponse(url.href, response);
  return response.arrayBuffer();
};

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

const MEDIA_PARENTS = new Set(["video", "audio"]);
const DIRECT_EXTERNAL_TAGS = new Set([
  "img",
  "picture",
  "video",
  "audio",
  "track",
]);

const isHtmlElement = (
  element: Element | null | undefined,
): element is Element =>
  element !== null &&
  element !== undefined &&
  element.namespaceURI === HTML_NAMESPACE;

export const isExternalTargetElement = (element: Element): boolean => {
  if (!isHtmlElement(element)) {
    return false;
  }
  if (DIRECT_EXTERNAL_TAGS.has(element.localName)) {
    return true;
  }
  if (element.localName === "source") {
    return (
      isHtmlElement(element.parentElement) &&
      MEDIA_PARENTS.has(element.parentElement.localName)
    );
  }
  return false;
};

// URL トークンにはカンマを含められる。末尾のカンマだけが候補の区切りになる。
// グループ 1: URL トークン（末尾カンマを含み得る）、グループ 2: 記述子（例: 2x, 800w）
const srcsetUrls = (element: Element): string[] =>
  Array.from(
    (element.getAttribute("srcset") ?? "").matchAll(
      /([^,\t\n\f\r ][^\t\n\f\r ]*)(?:(?<=,)|[\t\n\f\r ]*([^,]*)(?:,|$))/g,
    ),
  ).flatMap(([, url, descriptor = ""]) => {
    const value = descriptor.trim();
    return value === "" ||
      /^(?:\d+w|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?x)$/.test(value)
      ? [url.replace(/,+$/, "")]
      : [];
  });

const imageSources = (img: Element): string[] => {
  const sources = srcsetUrls(img);
  if (
    !isHtmlElement(img.parentElement) ||
    img.parentElement.localName !== "picture"
  ) {
    return sources;
  }
  for (
    let sibling = img.previousElementSibling;
    sibling;
    sibling = sibling.previousElementSibling
  ) {
    if (isHtmlElement(sibling) && sibling.localName === "source") {
      sources.push(...srcsetUrls(sibling));
    }
  }
  return sources;
};

const currentSrcOf = (element: Element): string | undefined => {
  if (
    "currentSrc" in element &&
    typeof element.currentSrc === "string" &&
    element.currentSrc.length > 0
  ) {
    return element.currentSrc;
  }
  return undefined;
};

const resolveResourceUrl = (raw: string, baseURI: string): string => {
  try {
    return new URL(raw, baseURI).href;
  } catch (error) {
    if (baseURI === "about:blank" && URL.canParse(raw, STATIC_ORIGIN)) {
      throw new CaClientError(
        `pageUrl is required to resolve relative external resource URL: ${raw}`,
        { code: CaClientErrorCode.Validation, cause: error },
      );
    }
    throw error;
  }
};

const resolvedSrcOf = (element: Element): string | undefined => {
  const src = element.getAttribute("src")?.trim();
  return src ? resolveResourceUrl(src, element.baseURI) : undefined;
};

const imgElementUrls = (element: Element): string[] => {
  const currentSrc = currentSrcOf(element);
  if (currentSrc !== undefined) {
    return [currentSrc];
  }
  const src = resolvedSrcOf(element);
  const candidates = imageSources(element).map((candidate) =>
    resolveResourceUrl(candidate, element.baseURI),
  );
  return [...new Set([...(src !== undefined ? [src] : []), ...candidates])];
};

const mediaElementUrls = (element: Element): string[] => {
  const direct = currentSrcOf(element) ?? resolvedSrcOf(element);
  if (direct !== undefined) {
    return [direct];
  }
  return [
    ...new Set(
      Array.from(element.children)
        .filter((child) => isHtmlElement(child) && child.localName === "source")
        .flatMap((source) => {
          const src = resolvedSrcOf(source);
          return src !== undefined ? [src] : [];
        }),
    ),
  ];
};

export const externalElementUrls = (element: Element): string[] => {
  if (!isExternalTargetElement(element)) {
    return [];
  }
  if (element.localName === "picture") {
    const img = Array.from(element.children).find(
      (child) => isHtmlElement(child) && child.localName === "img",
    );
    return img ? externalElementUrls(img) : [];
  }
  if (element.localName === "img") {
    return imgElementUrls(element);
  }
  if (MEDIA_PARENTS.has(element.localName)) {
    return mediaElementUrls(element);
  }
  const src = resolvedSrcOf(element);
  return src !== undefined ? [src] : [];
};

export const externalResourceUrls = (
  document: Document,
  cssSelector: string,
): string[] => [
  ...new Set(
    Array.from(document.documentElement.querySelectorAll(cssSelector)).flatMap(
      (element) => externalElementUrls(element),
    ),
  ),
];

export const computeExternalIntegrity = async (
  urls: string[],
  readResource: ReadResource,
): Promise<string> => {
  const hashes = await Promise.all(
    urls.map(async (url) =>
      (
        await createIntegrityMetadataSet(["sha256"], await readResource(url))
      ).toString(),
    ),
  );
  return [...new Set(hashes)].sort().join(" ");
};

export const computeExternalTarget = async (
  cssSelector: string,
  urls: string[],
  readResource: ReadResource,
): Promise<ExternalResourceTarget> => ({
  type: EXTERNAL_RESOURCE_TARGET,
  cssSelector,
  integrity: await computeExternalIntegrity(urls, readResource),
});

export const resolveExternalTargetUrls = (
  document: Document,
  target: Pick<ExtractedTarget, "cssSelector" | "integrity">,
): string[] => {
  const elements = (
    target.cssSelector === undefined
      ? Array.from(
          document.documentElement.querySelectorAll("[integrity]"),
        ).filter(
          (element) => element.getAttribute("integrity") === target.integrity,
        )
      : Array.from(
          document.documentElement.querySelectorAll(target.cssSelector),
        )
  ).filter(isExternalTargetElement);
  const perElement = elements.map((element) => externalElementUrls(element));
  if (perElement.some((urls) => urls.length === 0)) {
    return [];
  }
  return [...new Set(perElement.flat())];
};

export const compareExternalTarget = async (
  document: Document,
  target: ExtractedTarget,
  readResource: ReadResource,
): Promise<{ current?: ExtractedTarget; valid: boolean }> => {
  let urls: string[];
  let expected: IntegrityMetadataSet;
  try {
    urls = resolveExternalTargetUrls(document, target);
    expected = new IntegrityMetadataSet(target.integrity);
  } catch (error) {
    if (error instanceof CaClientError) {
      throw error;
    }
    return { valid: false };
  }
  const algorithms = expected.strongestHashAlgorithms;
  if (urls.length === 0 || algorithms.length === 0) {
    return { valid: false };
  }
  const hashes = await Promise.all(
    urls.map(async (url) =>
      createIntegrityMetadataSet(algorithms, await readResource(url)),
    ),
  );
  return {
    current: {
      ...target,
      integrity: [...new Set(hashes.map((hash) => hash.toString()))]
        .sort()
        .join(" "),
    },
    valid: hashes.every((hash) =>
      [...hash].some((metadata) => expected.match(metadata)),
    ),
  };
};

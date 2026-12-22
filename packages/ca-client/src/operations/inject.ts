import type { JSDOM } from "jsdom";
import { posix } from "node:path";
import { CAS_SCRIPT_TYPE, localCasSourcesOf } from "../cas/source.ts";
import {
  computeExternalIntegrity,
  externalElementUrls,
  isExternalTargetElement,
  type ReadResource,
} from "../targets/external.ts";
import { writeText } from "../utils/file.ts";
import { elementLocation } from "../utils/html.ts";
import { listFiles } from "../utils/paths.ts";
import type { CaConfig } from "./config.ts";
import { builtPageUrl, readBuiltResource } from "./external.ts";
import {
  externalResourcesFor,
  forEachPage,
  isExcluded,
  pathnameOf,
  pathToCasName,
  selectorFor,
  type Page,
} from "./page.ts";

export type InjectReport = {
  injected: string[];
  integrity: string[];
  problems: { pathname: string; problem: string }[];
};

type HtmlEdit = { start: number; end: number; text: string };

const escapeAttr = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

export const casTagFor = (config: CaConfig, pathname: string): string =>
  `<script type="${CAS_SCRIPT_TYPE}" src="${escapeAttr(
    posix.join(config.cas.basePath, `${pathToCasName(pathname)}.cas.json`),
  )}"></script>`;

const insertionOffset = (dom: JSDOM): number | undefined => {
  const { head, body } = dom.window.document;
  const firstInBody = body.firstChild && dom.nodeLocation(body.firstChild);
  return (
    elementLocation(dom, head)?.endTag?.startOffset ??
    elementLocation(dom, body)?.startTag?.startOffset ??
    firstInBody?.startOffset
  );
};

type StartTag = NonNullable<ReturnType<typeof elementLocation>>["startTag"];

const integrityAttrEdit = (
  startTag: NonNullable<StartTag>,
  html: string,
  integrity: string,
): HtmlEdit => {
  const text = `integrity="${integrity}"`;
  const current = startTag.attrs?.integrity;
  if (current) {
    return { start: current.startOffset, end: current.endOffset, text };
  }
  const close = startTag.endOffset - 1;
  const at = html[close - 1] === "/" ? close - 1 : close;
  return { start: at, end: at, text: ` ${text}` };
};

const integrityEditOf = async (
  page: { dom: JSDOM; html: string },
  element: Element,
  readResource: ReadResource,
): Promise<{ edit: HtmlEdit } | { problem: string } | undefined> => {
  if (!isExternalTargetElement(element)) {
    return undefined;
  }
  let urls: string[];
  try {
    urls = externalElementUrls(element);
  } catch (error) {
    return {
      problem: `cannot compute integrity for <${element.localName}>: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (urls.length === 0) {
    return {
      problem: `cannot compute integrity for <${element.localName}>: no resource URL`,
    };
  }
  let integrity: string;
  try {
    integrity = await computeExternalIntegrity(urls, readResource);
  } catch (error) {
    return {
      problem: `cannot compute integrity for <${element.localName}>: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (element.getAttribute("integrity") === integrity) {
    return undefined;
  }
  const startTag = elementLocation(page.dom, element)?.startTag;
  if (!startTag) {
    return { problem: `cannot locate the element: <${element.localName}>` };
  }
  return { edit: integrityAttrEdit(startTag, page.html, integrity) };
};

const integrityEdits = async (
  config: CaConfig,
  dom: JSDOM,
  html: string,
  htmlFile: string,
  pathname: string,
): Promise<{ edits: HtmlEdit[]; problems: string[] }> => {
  const rules = externalResourcesFor(config, pathname).filter(
    (rule) => rule.by === "integrity",
  );
  if (rules.length === 0) {
    return { edits: [], problems: [] };
  }
  dom.reconfigure({ url: builtPageUrl(config, htmlFile) });
  const cache = new Map<string, Promise<ArrayBuffer>>();
  const read = readBuiltResource(config);
  const readResource: ReadResource = (url) => {
    const bytes = cache.get(url) ?? read(url);
    cache.set(url, bytes);
    return bytes;
  };
  const elements = new Set<Element>();
  const problems: string[] = [];
  for (const rule of rules) {
    try {
      const matched = dom.window.document.documentElement.querySelectorAll(
        rule.selector,
      );
      matched.forEach((element) => elements.add(element));
    } catch (error) {
      problems.push(
        `invalid externalResources selector "${rule.selector}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const results = await Promise.all(
    [...elements].map((element) =>
      integrityEditOf({ dom, html }, element, readResource),
    ),
  );
  return {
    edits: results.flatMap((result) =>
      result && "edit" in result ? [result.edit] : [],
    ),
    problems: [
      ...problems,
      ...results.flatMap((result) =>
        result && "problem" in result ? [result.problem] : [],
      ),
    ],
  };
};

const applyEdits = (html: string, edits: HtmlEdit[]) =>
  [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce(
      (out, { start, end, text }) =>
        `${out.slice(0, start)}${text}${out.slice(end)}`,
      html,
    );

const injectPage = async (
  config: CaConfig,
  { file: htmlFile, html, dom }: Page,
  check: boolean,
  report: InjectReport,
): Promise<void> => {
  const pathname = pathnameOf(config.distDir, htmlFile);
  const selector = selectorFor(config, pathname, undefined);
  if (
    selector === undefined ||
    dom.window.document.querySelector(selector) === null
  ) {
    return;
  }
  const edits: HtmlEdit[] = [];
  if (localCasSourcesOf(dom, config, htmlFile, html).length === 0) {
    const offset = insertionOffset(dom);
    if (offset === undefined) {
      report.problems.push({
        pathname,
        problem: "no place to insert the CAS tag",
      });
    } else {
      edits.push({
        start: offset,
        end: offset,
        text: casTagFor(config, pathname),
      });
      report.injected.push(pathname);
    }
  }
  const external = await integrityEdits(config, dom, html, htmlFile, pathname);
  report.problems.push(
    ...external.problems.map((problem) => ({ pathname, problem })),
  );
  if (external.edits.length > 0) {
    report.integrity.push(pathname);
  }
  edits.push(...external.edits);
  if (edits.length > 0 && !check) {
    await writeText(htmlFile, applyEdits(html, edits));
  }
};

export type InjectOptions = {
  /** true なら HTML を書かず、足りないタグと古い integrity を返す。 */
  check: boolean;
};

export const inject = async (
  config: CaConfig,
  options: InjectOptions,
): Promise<InjectReport> => {
  const report: InjectReport = { injected: [], integrity: [], problems: [] };
  const files = (await listFiles(config.distDir, ".html")).filter(
    (file) => !isExcluded(config, pathnameOf(config.distDir, file)),
  );
  await forEachPage(files, (page) =>
    injectPage(config, page, options.check, report),
  );
  return report;
};

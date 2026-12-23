import type { JSDOM } from "jsdom";
import { posix } from "node:path";
import { CAS_SCRIPT_TYPE, localCasSourcesOf } from "../cas/source.ts";
import { writeText } from "../utils/file.ts";
import { elementLocation } from "../utils/html.ts";
import { listFiles } from "../utils/paths.ts";
import type { CaConfig } from "./config.ts";
import {
  forEachPage,
  isExcluded,
  pathnameOf,
  pathToCasName,
  selectorFor,
  type Page,
} from "./page.ts";

export type InjectReport = {
  injected: string[];
  problems: { pathname: string; problem: string }[];
};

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
  if (localCasSourcesOf(dom, config, htmlFile, html).length > 0) {
    return;
  }
  const offset = insertionOffset(dom);
  if (offset === undefined) {
    report.problems.push({
      pathname,
      problem: "no place to insert the CAS tag",
    });
    return;
  }
  report.injected.push(pathname);
  if (!check) {
    await writeText(
      htmlFile,
      html.slice(0, offset) + casTagFor(config, pathname) + html.slice(offset),
    );
  }
};

export type InjectOptions = {
  /** true なら HTML を書かず、CAS タグがないページ を返す。 */
  check: boolean;
};

export const inject = async (
  config: CaConfig,
  options: InjectOptions,
): Promise<InjectReport> => {
  const report: InjectReport = { injected: [], problems: [] };
  const files = (await listFiles(config.distDir, ".html")).filter(
    (file) => !isExcluded(config, pathnameOf(config.distDir, file)),
  );
  await forEachPage(files, (page) =>
    injectPage(config, page, options.check, report),
  );
  return report;
};

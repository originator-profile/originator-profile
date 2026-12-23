import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { CaClientError, CaClientErrorCode } from "../errors.ts";
import { toFileError } from "../utils/file.ts";

export type SelectorRule = {
  match?: string;
  /** `parseCaConfig` が `match` から作る。 */
  matchRe?: RegExp;
  selector: string;
};

export type ExternalResourceRule = {
  match?: string;
  /** `parseCaConfig` が `match` から作る。 */
  matchRe?: RegExp;
  selector: string;
  by: "selector" | "integrity";
};

export type CaConfig = {
  issuer: string;
  distDir: string;
  publicDir: string;
  origins?: string[];
  selectors: SelectorRule[];
  exclude?: string[];
  /** `parseCaConfig` が `exclude` のパス glob から作る。 */
  excludeRe: RegExp[];
  externalResources?: ExternalResourceRule[];
  defaults: { author?: string[]; editor?: string[]; genre?: string };
  cas: { basePath: string };
};

const DEFAULT_CAS_BASE_PATH = "/cas";

const fail = (message: string): never => {
  throw new CaClientError(`ca config: ${message}`, {
    code: CaClientErrorCode.Config,
  });
};

const strings = (value: unknown, key: string): string[] | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    return fail(`${key} must be an array of strings`);
  }
  return value;
};

const LOCALHOSTS = ["localhost", "127.0.0.1", "[::1]"];

export const parseOrigin = (value: string): string => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail(`origins: ${value} is not a URL`);
  }
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && LOCALHOSTS.includes(url.hostname))
  ) {
    fail(
      `origins: ${value} must use https (http is allowed only for localhost)`,
    );
  }
  if (`${url.origin}/` !== url.href.replace(/\/?$/, "/")) {
    fail(`origins: ${value} must be an origin without a path`);
  }
  return url.origin;
};

export const parseIssuer = (value: string): string =>
  value.startsWith("dns:")
    ? value
    : fail(`issuer must be an OP ID starting with "dns:" (got ${value})`);

export const parsePattern = (value: string, key: string): string => {
  try {
    new RegExp(value);
  } catch {
    fail(`${key}: ${value} is not a regular expression`);
  }
  return value;
};

const escapeRegexChar = (char: string): string =>
  /[.+^${}()|[\]\\?]/.test(char) ? `\\${char}` : char;

/** `*` / 連続する `*` を1トークンとして読み、RegExp 断片と次の index を返す。 */
const takeGlobToken = (
  pattern: string,
  index: number,
): { source: string; next: number } => {
  if (pattern[index] !== "*") {
    return { source: escapeRegexChar(pattern[index]), next: index + 1 };
  }
  let end = index + 1;
  while (pattern[end] === "*") {
    end += 1;
  }
  return {
    source: end - index > 1 ? ".*" : "[^/]*",
    next: end,
  };
};

/**
 * パス glob（`*` / `**`）を pathname 照合用 RegExp にする。
 * WordPress の除外ルールと同じく、`*` は `/` 以外、`**` は `/` 含む任意文字。
 * `?` などそれ以外はリテラル。`/drafts/**` は `/drafts` 本体には一致しない。
 */
export const pathPatternToRegExp = (pattern: string): RegExp => {
  const normalized =
    pattern.startsWith("/") || pattern.startsWith("**")
      ? pattern
      : `/${pattern}`;
  let source = "^";
  for (let i = 0; i < normalized.length; ) {
    const token = takeGlobToken(normalized, i);
    source += token.source;
    i = token.next;
  }
  return new RegExp(`${source}$`);
};

export const parsePathPattern = (value: string, key = "exclude"): string => {
  if (value === "") {
    fail(`${key} must not be empty`);
  }
  return value;
};

const parseSelectors = (value: unknown): SelectorRule[] => {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some(
      (rule) =>
        typeof rule?.selector !== "string" ||
        (rule.match !== undefined && typeof rule.match !== "string"),
    )
  ) {
    fail("selectors must be a non-empty array of { match?, selector }");
  }
  return (value as { match?: string; selector: string }[]).map((rule) => {
    const match =
      rule.match !== undefined
        ? parsePattern(rule.match, "selectors.match")
        : undefined;
    return {
      selector: rule.selector,
      ...(match !== undefined ? { match, matchRe: new RegExp(match) } : {}),
    };
  });
};

const parseExternalResources = (
  value: unknown,
): ExternalResourceRule[] | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (
    !Array.isArray(value) ||
    value.some(
      (rule) =>
        typeof rule !== "object" ||
        rule === null ||
        typeof rule.selector !== "string" ||
        rule.selector === "" ||
        (rule.match !== undefined && typeof rule.match !== "string") ||
        (rule.by !== undefined &&
          rule.by !== "selector" &&
          rule.by !== "integrity"),
    )
  ) {
    fail(
      'externalResources must be an array of { match?, selector, by?: "selector" | "integrity" }',
    );
  }
  return (
    value as {
      match?: string;
      selector: string;
      by?: "selector" | "integrity";
    }[]
  ).map((rule) => {
    const match =
      rule.match !== undefined
        ? parsePattern(rule.match, "externalResources.match")
        : undefined;
    return {
      selector: rule.selector,
      by: rule.by ?? "selector",
      ...(match !== undefined ? { match, matchRe: new RegExp(match) } : {}),
    };
  });
};

const parseCasBasePath = (value: unknown): string => {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.startsWith("//") ||
    /^[a-z][a-z0-9+.-]*:/i.test(value) ||
    /[?#\\]/.test(value)
  ) {
    return fail("cas.basePath must be a directory path (e.g. /cas)");
  }
  const segments = value.split("/").filter(Boolean);
  // URL で . や .. と解釈されるセグメントはエンコードされていても拒否する。
  if (segments.some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment))) {
    return fail("cas.basePath must not contain . or .. segments");
  }
  return `/${segments.join("/")}`;
};

const parseCas = (value: unknown): CaConfig["cas"] => {
  const cas = (value ?? {}) as Record<string, unknown>;
  if (cas.mode !== undefined && cas.mode !== "file") {
    fail(
      "cas.mode is not supported; CAS files are always written under publicDir",
    );
  }
  if (cas.path !== undefined) {
    fail(
      "cas.path is no longer supported; replace it with cas.basePath and specify only the directory (e.g. /assets/cas instead of /assets/cas/{path}.cas.json)",
    );
  }
  const { basePath = DEFAULT_CAS_BASE_PATH } = cas;
  return { basePath: parseCasBasePath(basePath) };
};

export const parseCaConfig = (raw: unknown, baseDir: string): CaConfig => {
  const value = (raw ?? {}) as Record<string, unknown>;
  const text = (key: string, fallback?: string): string => {
    const item = value[key] ?? fallback;
    return typeof item === "string" && item !== ""
      ? item
      : fail(`${key} is required and must be a string`);
  };
  const issuer = parseIssuer(text("issuer"));
  const selectors = parseSelectors(value.selectors);
  const defaults = (value.defaults ?? {}) as Record<string, unknown>;
  if (defaults.genre !== undefined && typeof defaults.genre !== "string") {
    fail("defaults.genre must be a string");
  }
  if (value.renewWithinDays !== undefined) {
    fail(
      "renewWithinDays is not supported; run `opca renew --all` on a schedule instead",
    );
  }
  const cas = parseCas(value.cas);
  const exclude = strings(value.exclude, "exclude")?.map((pattern) =>
    parsePathPattern(pattern),
  );
  return {
    issuer,
    distDir: resolve(baseDir, text("distDir", "dist")),
    publicDir: resolve(baseDir, text("publicDir", "public")),
    origins: strings(value.origins, "origins")?.map(parseOrigin),
    selectors,
    exclude,
    excludeRe: (exclude ?? []).map(pathPatternToRegExp),
    externalResources: parseExternalResources(value.externalResources),
    defaults: {
      author: strings(defaults.author, "defaults.author"),
      editor: strings(defaults.editor, "defaults.editor"),
      genre: defaults.genre as string | undefined,
    },
    cas,
  };
};

export const loadCaConfig = async (file: string): Promise<CaConfig> => {
  const path = resolve(file);
  let content: string;
  try {
    content = await readFile(path, "utf-8");
  } catch (error) {
    throw toFileError(`Failed to read ca config ${path}`, error);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch (error) {
    throw new CaClientError(`ca config: ${path} is not valid JSON`, {
      code: CaClientErrorCode.Config,
      cause: error,
    });
  }
  return parseCaConfig(raw, dirname(path));
};

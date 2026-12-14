import type { UnsignedContentAttestation } from "@originator-profile/model";
import { glob, readFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { createIntegrityMetadata } from "websri";
import type { CaClient } from "../ca-server/create-ca-client.ts";
import { decodeCa, type DecodedCa } from "../ca/decode.ts";
import { isExpired } from "../ca/expiry.ts";
import { imageOf } from "../ca/image.ts";
import {
  distCopyOf,
  localCasSourcesOf,
  locationOf,
  ownCaSourceOf,
  readCas,
  recordedOf,
  upsertOwnCa,
  usesDeprecatedType,
  type CasLocation,
  type CasSource,
} from "../cas/source.ts";
import { CaClientError, CaClientErrorCode, withContext } from "../errors.ts";
import {
  compareTargets,
  type CompareTargetsOptions,
} from "../targets/compare.ts";
import {
  computeExternalTarget,
  EXTERNAL_RESOURCE_TARGET,
  externalResourceUrls,
} from "../targets/external.ts";
import { readText, writeText } from "../utils/file.ts";
import { listFiles } from "../utils/paths.ts";
import type { CaConfig } from "./config.ts";
import {
  builtPageUrl,
  readBuiltResource,
  readLocalResource,
} from "./external.ts";
import {
  buildUnsignedCa,
  externalResourcesFor,
  forEachPage,
  isExcluded,
  metadataDiff,
  pathnameOf,
  UnissuableError,
  type MetadataField,
  type Page,
} from "./page.ts";
import { resolveTargetContent } from "./sign.ts";

export type PageStatus = "ok" | "missing" | "drifted" | "expired";

export type PageReport = {
  pathname: string;
  cas: CasLocation;
  status: PageStatus;
  expiresAt?: string;
  drift?: ("target" | MetadataField)[];
  deprecatedType?: true;
  problem?: string;
};

export type ScanReport = {
  pages: PageReport[];
  orphans: string[];
  staleCopies: { from: string; to: string }[];
};

export type IssuedPage = {
  pathname: string;
  cas: CasLocation;
  action: "create" | "update";
};

export type SyncReport = ScanReport & {
  issued: IssuedPage[];
  /** staleCopies のうち、書き直した distDir 側のコピー。 */
  copied: string[];
};

export type SyncOptions = {
  /** ページを照合し終え、署名を始める前に呼ぶ。 */
  onScanned?: (report: ScanReport) => void;
} & (
  | {
      /** CAS を書かず、照合した結果だけを返す。 */
      check: true;
    }
  | {
      check: false;
      signer: Pick<CaClient, "sign">;
      /** ページの CA を署名して書くたびに呼ぶ。 */
      onIssued?: (page: IssuedPage) => void;
    }
);

type Pending = {
  report: PageReport;
  source: CasSource;
  comparison: Omit<CompareTargetsOptions, "jwt">;
  uca: UnsignedContentAttestation;
  existed: boolean;
};

type ScanState = {
  pages: PageReport[];
  pending: Pending[];
  referenced: Set<string>;
  staleCopies: ScanReport["staleCopies"];
};

type Drift = NonNullable<PageReport["drift"]>;

const staleCopyOf = async (
  source: CasSource,
  config: CaConfig,
): Promise<ScanReport["staleCopies"][number] | undefined> => {
  const copy = distCopyOf(source.path, config);
  if (copy === undefined) {
    return undefined;
  }
  const [deployed, published] = await Promise.all([
    readFile(copy, "utf-8").catch(() => undefined),
    readText(source.path),
  ]);
  return deployed === published ? undefined : { from: source.path, to: copy };
};

const populateImageDigestSri = async (
  uca: UnsignedContentAttestation,
  readLocal: (url: string) => Promise<ArrayBuffer | undefined>,
): Promise<void> => {
  const image = imageOf(uca.credentialSubject);
  if (image === undefined || image.digestSRI !== undefined) {
    return;
  }
  try {
    const bytes = await readLocal(image.id);
    if (bytes === undefined) {
      return;
    }
    const metadata = await createIntegrityMetadata("sha256", bytes);
    image.digestSRI = metadata.toString();
  } catch (error) {
    throw new UnissuableError(
      `cannot compute digestSRI for image ${image.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

const unsignedCaOf = async (
  input: Parameters<typeof buildUnsignedCa>[0],
  comparison: Omit<CompareTargetsOptions, "jwt"> & {
    readResource: NonNullable<CompareTargetsOptions["readResource"]>;
  },
): Promise<{ uca?: UnsignedContentAttestation; problem?: string }> => {
  try {
    const uca = buildUnsignedCa(input);
    const selectors = externalResourcesFor(
      input.config,
      input.pathname,
      input.recorded,
    )
      .filter((rule) => rule.by === "selector")
      .map((rule) => rule.selector);
    const targets = await Promise.all(
      [...new Set(selectors)].map(async (selector) => {
        try {
          const urls = externalResourceUrls(input.document, selector);
          return urls.length === 0
            ? []
            : [
                await computeExternalTarget(
                  selector,
                  urls,
                  comparison.readResource,
                ),
              ];
        } catch (error) {
          throw new UnissuableError(
            `cannot compute integrity for ${selector}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }),
    );
    uca.target.push(...targets.flat());
    await populateImageDigestSri(uca, readLocalResource(input.config));
    return { uca };
  } catch (error) {
    if (!(error instanceof UnissuableError)) {
      throw error;
    }
    return { problem: error.message };
  }
};

const setsEqual = (left: Set<string>, right: Set<string>): boolean =>
  left.size === right.size && [...left].every((value) => right.has(value));

const externalTargetsMatch = (
  uca: UnsignedContentAttestation,
  cas: DecodedCa,
): boolean => {
  const expectedSelectors = new Set(
    uca.target.flatMap((target) =>
      target.type === EXTERNAL_RESOURCE_TARGET &&
      target.cssSelector !== undefined
        ? [target.cssSelector]
        : [],
    ),
  );
  const actualSelectors = new Set(recordedOf(cas.payload).externalSelectors);
  const expectedIntegrities = new Set(
    uca.target.flatMap((target) =>
      target.type === EXTERNAL_RESOURCE_TARGET &&
      target.cssSelector === undefined &&
      typeof target.integrity === "string"
        ? [target.integrity]
        : [],
    ),
  );
  const casTargets = Array.isArray(cas.payload.target)
    ? (cas.payload.target as Array<{
        type?: string;
        cssSelector?: unknown;
        integrity?: unknown;
      }>)
    : [];
  const actualIntegrities = new Set(
    casTargets.flatMap((target) =>
      target.type === EXTERNAL_RESOURCE_TARGET &&
      target.cssSelector === undefined &&
      typeof target.integrity === "string"
        ? [target.integrity]
        : [],
    ),
  );
  return (
    setsEqual(expectedSelectors, actualSelectors) &&
    setsEqual(expectedIntegrities, actualIntegrities)
  );
};

const driftOfPage = async (
  comparison: Omit<CompareTargetsOptions, "jwt">,
  cas: DecodedCa | undefined,
  uca: UnsignedContentAttestation | undefined,
): Promise<Drift> => {
  if (cas === undefined) {
    return [];
  }
  let targetOk: boolean;
  try {
    const { status } = await compareTargets({ ...comparison, jwt: cas.jwt });
    targetOk =
      status === "ok" && (uca === undefined || externalTargetsMatch(uca, cas));
  } catch (error) {
    if (
      uca !== undefined ||
      (error instanceof CaClientError && error.code === CaClientErrorCode.Http)
    ) {
      throw error;
    }
    targetOk = false;
  }
  return [
    ...(targetOk ? [] : ["target" as const]),
    ...(uca ? metadataDiff(uca, cas.payload) : []),
  ];
};

const statusOf = (cas: DecodedCa | undefined, drift: Drift): PageStatus => {
  if (cas === undefined) {
    return "missing";
  }
  if (drift.length > 0) {
    return "drifted";
  }
  return isExpired(cas.expiresAt) ? "expired" : "ok";
};

const pageReportOf = (input: {
  pathname: string;
  source: CasSource;
  status: PageStatus;
  cas: DecodedCa | undefined;
  drift: Drift;
  deprecatedType: boolean;
  problem: string | undefined;
}): PageReport => ({
  pathname: input.pathname,
  cas: locationOf(input.source),
  status: input.status,
  ...(input.cas?.expiresAt
    ? { expiresAt: input.cas.expiresAt.toISOString() }
    : {}),
  ...(input.drift.length > 0 ? { drift: input.drift } : {}),
  ...(input.deprecatedType ? { deprecatedType: true } : {}),
  ...(input.problem ? { problem: input.problem } : {}),
});

const scanPage = async (
  config: CaConfig,
  { file: htmlFile, html, dom }: Page,
  state: ScanState,
): Promise<void> => {
  for (const source of localCasSourcesOf(dom, config, htmlFile, html)) {
    state.referenced.add(source.path);
  }
  const source = await ownCaSourceOf(dom, config, htmlFile, html);
  const pathname = pathnameOf(config.distDir, htmlFile);
  if (source === undefined || isExcluded(config, pathname)) {
    return;
  }
  const cas = await readCas(source, config.issuer);
  const staleCopy = cas && (await staleCopyOf(source, config));
  if (staleCopy) {
    state.staleCopies.push(staleCopy);
  }
  const pageUrl = builtPageUrl(config, htmlFile);
  dom.reconfigure({ url: pageUrl });
  const cache = new Map<string, Promise<ArrayBuffer>>();
  const read = readBuiltResource(config);
  const comparison = {
    html,
    pageUrl,
    readResource: (url: string) => {
      const bytes = cache.get(url) ?? read(url);
      cache.set(url, bytes);
      return bytes;
    },
  };
  const { uca, problem } = await unsignedCaOf(
    {
      config,
      document: dom.window.document,
      pathname,
      recorded: cas && recordedOf(cas.payload),
      contentPath: relative(process.cwd(), htmlFile),
    },
    comparison,
  );
  const drift = await driftOfPage(comparison, cas, uca);
  const status = statusOf(cas, drift);
  const report = pageReportOf({
    pathname,
    source,
    status,
    cas,
    drift,
    deprecatedType: usesDeprecatedType(dom),
    problem,
  });
  state.pages.push(report);
  if ((status === "missing" || status === "drifted") && uca !== undefined) {
    state.pending.push({
      report,
      source,
      comparison: { ...comparison, readResource: read },
      uca,
      existed: cas !== undefined,
    });
  }
};

const orphansOf = async (referenced: Set<string>): Promise<string[]> => {
  const dirs = [...new Set([...referenced].map((file) => dirname(file)))];
  const files = await Promise.all(
    dirs.map((cwd) =>
      Array.fromAsync(glob("*.cas.json", { cwd }), (file) =>
        resolve(cwd, file),
      ),
    ),
  );
  return files
    .flat()
    .filter((file) => !referenced.has(file))
    .sort();
};

const scan = async (
  config: CaConfig,
): Promise<{ report: ScanReport; pending: Pending[] }> => {
  const state: ScanState = {
    pages: [],
    pending: [],
    referenced: new Set(),
    staleCopies: [],
  };
  await forEachPage(await listFiles(config.distDir, ".html"), (page) =>
    scanPage(config, page, state),
  );
  return {
    report: {
      pages: state.pages,
      orphans: await orphansOf(state.referenced),
      staleCopies: state.staleCopies,
    },
    pending: state.pending,
  };
};

export class UnissuablePagesError extends CaClientError {
  readonly pages: PageReport[];

  constructor(pages: PageReport[]) {
    super(
      [
        `Cannot build a CA for ${pages.length} page(s)`,
        ...pages.map((page) => `  - ${page.pathname}: ${page.problem}`),
      ].join("\n"),
      { code: CaClientErrorCode.Validation },
    );
    this.name = "UnissuablePagesError";
    this.pages = pages;
  }
}

type SignOptions = Extract<SyncOptions, { check: false }>;

const signPage = async (
  config: CaConfig,
  { report: page, source, comparison, uca, existed }: Pending,
  options: SignOptions,
): Promise<IssuedPage> => {
  let jwt: string;
  try {
    const { uca: resolved } = await resolveTargetContent(uca, process.cwd());
    jwt = await options.signer.sign(resolved);
  } catch (error) {
    throw withContext(`sign ${page.pathname}`, error);
  }
  // compareTargets はバイト列の整合性、externalTargetsMatch は記録されたセレクター・integrity 構成の一致を確認する
  const { status } = await compareTargets({ ...comparison, jwt });
  if (status !== "ok" || !externalTargetsMatch(uca, decodeCa(jwt))) {
    throw new CaClientError(
      `Verification failed: the CAS for ${page.pathname} does not match the built page`,
      { code: CaClientErrorCode.Verification },
    );
  }
  await upsertOwnCa(source, jwt, config);
  const issued: IssuedPage = {
    pathname: page.pathname,
    cas: page.cas,
    action: existed ? "update" : "create",
  };
  options.onIssued?.(issued);
  return issued;
};

const signPending = async (
  config: CaConfig,
  pending: Pending[],
  options: SignOptions,
): Promise<IssuedPage[]> => {
  const issued: IssuedPage[] = [];
  for (const item of pending) {
    // oxlint-disable-next-line no-await-in-loop -- 複数のページが同じ CAS ファイルを書き換えることがあるので、1 ページずつ署名して書く
    issued.push(await signPage(config, item, options));
  }
  return issued;
};

const refreshCopies = async (
  staleCopies: ScanReport["staleCopies"],
): Promise<string[]> => {
  const copies = new Map(staleCopies.map(({ from, to }) => [to, from]));
  const copied = await Promise.all(
    Array.from(copies, async ([to, from]) => {
      const content = await readText(from);
      if ((await readFile(to, "utf-8").catch(() => undefined)) === content) {
        return undefined;
      }
      await writeText(to, content);
      return to;
    }),
  );
  return copied.filter((to) => to !== undefined);
};

export const sync = async (
  config: CaConfig,
  options: SyncOptions,
): Promise<SyncReport> => {
  const { report, pending } = await scan(config);
  options.onScanned?.(report);
  const unissuable = report.pages.filter((page) => page.problem !== undefined);
  if (options.check) {
    if (unissuable.length > 0) {
      throw new UnissuablePagesError(unissuable);
    }
    return { ...report, issued: [], copied: [] };
  }
  const issued = await signPending(config, pending, options);
  const copied = await refreshCopies(report.staleCopies);
  if (unissuable.length > 0) {
    throw new UnissuablePagesError(unissuable);
  }
  return { ...report, issued, copied };
};

import { deserializeIfError } from "@originator-profile/core";
import type {
  ContentAttestationSet,
  SiteProfile,
} from "@originator-profile/model";
import type { FetchSiteProfileSuccess } from "@originator-profile/presentation";
import {
  listInputDependencies,
  unresolvedIssuersOf,
  verifyDocument,
  verifyRegistry,
  type FetchIntegrityResult,
  type SecuringResult,
  type SharedOriginators,
  type VerificationTarget,
  type DocumentVerificationResult as VerifiedDocument,
  type VerifyIntegrity,
} from "@originator-profile/verify";
import { injectContentScripts } from "../content-script-injection";
import {
  isSiteProfileFetchError,
  isSiteProfileUnanswered,
  verifyFetchedWebsite,
} from "../site-profile/verify-website";
import { getAllFrames, getFrame } from "../utils/frames";
import { originOf } from "../utils/origin";
import { getRegistry } from "../utils/registry-ops";
import { toDocumentCredentials } from "./credentials";
import { verificationMessenger } from "./events";
import {
  dependsOnRenderedResult,
  digestOf,
  invalidate,
  InvalidationType,
  isAllowedUrlConsistent,
  isReusable,
  isSiteProfileReusable,
  isStillValid,
  toInputIdentity,
  VerificationIncomplete,
} from "./identity";
import {
  getRegistryEntry,
  getSiteProfileEntry,
  getSiteProfileEntryFor,
  getVerificationEntry,
  listVerificationEntries,
  removeCachedEntries,
  removeDocumentSiteProfileEntry,
  removeDocumentSiteProfiles,
  restoreSiteProfileEntry,
  setDocumentSiteProfileEntry,
  setRegistryEntry,
  setSiteProfileEntry,
  setVerificationEntry,
  trackDocument,
  untrackTab,
} from "./store";
import type {
  DocumentCredentials,
  DocumentVerificationResult,
  InputIdentity,
  RegistryEntry,
  SiteProfileEntry,
  StoredCredentials,
  VerificationEntry,
  VerificationSubject,
} from "./types";

type SettledSiteProfile = Extract<SiteProfileEntry, { state: "settled" }>;
type SettledEntry = Extract<VerificationEntry, { state: "settled" }>;

type Destination = { tabId: number; frameId: number; documentId: string };

/**
 * 検証範囲の方針
 *
 * - `full`: Site Profile と文書の OPS をすべて検証する
 * - `presented`: 利用者に提示する Website Profile と CA の検証に必要な発信者だけを
 *   検証する。Website Profile はユーザーの言語で選ぶ
 */
export type VerificationScope = "full" | "presented";

/** 検証を始めた契機 */
type Trigger = {
  /** bfcache から復元された */
  restored?: boolean;
  /** 保持している結果を再利用しない */
  force?: boolean;
};

/**
 * 保持している結果を再利用できるか
 *
 * bfcache から復元された文書の結果が rendered result に依存する場合は、
 * 改めて検証する。
 */
async function canReuse(
  documentId: string,
  current: InputIdentity,
  trigger: Trigger,
): Promise<boolean> {
  if (trigger.force) return false;
  const previous = await getVerificationEntry(documentId);
  if (trigger.restored && dependsOnRenderedResult(previous)) return false;
  return isReusable(previous, current, new Date());
}

/**
 * 保持する検証結果から、VC の原文を除く
 *
 * 復号したペイロードは outcome にあり、原文は表示に用いないため保持しない。
 */
function withoutSources<T extends { securingResults: SecuringResult[] }>(
  result: T,
): T {
  return {
    ...result,
    securingResults: result.securingResults.map(
      ({ source: _, ...rest }) => rest,
    ),
  };
}

/** 検証結果から、保持できない検証対象と VC の原文を除く */
function toStoredResult(
  result: VerifiedDocument<VerificationTarget>,
): DocumentVerificationResult {
  if (!result.outcome) return withoutSources(result);
  const { target: _, ...outcome } = result.outcome;
  return withoutSources({ ...result, outcome });
}

/** 保持するクレデンシャル。原文を除き、取得経路だけを残す */
const toStoredCredentials = ({
  ops,
  cas,
  opMeta,
}: DocumentCredentials): StoredCredentials => ({
  ops: ops.map(({ source }) => ({ source })),
  cas: cas.map(({ source }) => ({ source })),
  opMeta,
});

/**
 * クレデンシャルのない文書の結果
 *
 * 検証の対象がないため検証しない。レジストリの検証結果を文書ごとに保持しない。
 */
const emptyResult = (url: string): DocumentVerificationResult => ({
  status: true,
  outcome: { originators: [], cas: [] },
  securingResults: [],
  warnings: [],
  info: [],
  verifiedAt: new Date().toISOString(),
  scope: [],
  inputRange: [{ kind: "document", url }],
});

/** オリジンの Site Profile を用いて確定した結果か */
const usesSiteProfileOf =
  (origin: string) =>
  (entry: VerificationEntry): entry is SettledEntry =>
    entry.state === "settled" &&
    entry.subject.origin === origin &&
    entry.result.inputRange.some(({ kind }) => kind === "site-profile");

/** 検証を完了できなかった文書の結果。表示が確定しないまま残らないようにする */
const incompleteEntry = (
  subject: VerificationSubject,
  error: unknown,
): VerificationEntry => ({
  state: "settled",
  subject,
  credentials: { ops: [], cas: [] },
  inputIdentity: { cas: [], ops: [], targets: [], evaluatedUrl: subject.url },
  result: {
    status: false,
    securingResults: [],
    warnings: [],
    info: [],
    errors: [
      {
        type: VerificationIncomplete,
        title: "Verification could not be completed",
        detail: error instanceof Error ? error.message : String(error),
      },
    ],
    verifiedAt: new Date().toISOString(),
    scope: [],
    inputRange: [],
  },
});

/** 文書内の Target Integrity 検証器 */
const DocumentIntegrityVerifier =
  ({ tabId, frameId, documentId }: Destination): VerifyIntegrity =>
  async (content) =>
    deserializeIfError(
      await verificationMessenger.sendMessage(
        "verifyDocumentIntegrity",
        { documentId, content },
        { tabId, frameId },
      ),
    ) as FetchIntegrityResult;

/** CAS の target が依存する入力が、すべて検証可能になる時点まで待つ */
async function awaitInputDependencies(
  { tabId, frameId, documentId }: Destination,
  cas: ContentAttestationSet,
) {
  const dependencies = new Set(
    listInputDependencies(cas).map(({ dependency }) => dependency),
  );
  await Promise.all(
    [...dependencies].map((dependency) =>
      verificationMessenger.sendMessage(
        "awaitInputDependency",
        { documentId, dependency },
        { tabId, frameId },
      ),
    ),
  );
}

/**
 * 文書の検証に用いる共有の発信者
 *
 * トップレベル文書では、そのオリジンの Web サイトの検証結果も用いる。Site Profile
 * が設置されていなければ用いない。Site Profile の検証に失敗していれば、その結果を
 * 渡して文書も失敗にする。
 */
const sharedOriginatorsOf = (
  registry: SharedOriginators["registry"],
  site?: SettledSiteProfile,
): SharedOriginators =>
  site && !isSiteProfileFetchError(site.result.errors?.[0])
    ? { registry, site: site.result }
    : { registry };

/** 文書に要求が届かなかったか、文書が応答する前に入れ替わった */
class DocumentUnreachable extends Error {
  constructor(
    readonly documentId: string,
    options: ErrorOptions,
  ) {
    super(`Document ${documentId} did not respond`, options);
  }
}

/**
 * 文書のオリジンの Site Profile を、その文書から取得する
 * @returns 取得した Site Profile。取得に失敗したら、その理由のエラー
 * @throws {DocumentUnreachable} 文書から応答を得られなかった
 */
async function fetchSiteProfileOf({
  tabId,
  frameId,
  documentId,
}: Destination): Promise<FetchSiteProfileSuccess | Error> {
  const response = await verificationMessenger
    .sendMessage("fetchDocumentSiteProfile", { documentId }, { tabId, frameId })
    .catch((cause: unknown) => {
      throw new DocumentUnreachable(documentId, { cause });
    });
  return deserializeIfError(response);
}

/**
 * Service Worker の検証パイプラインを登録する
 *
 * 文書ごとに独立して、クレデンシャルの取得・入力依存対象の待ち合わせ・検証を
 * おこない、結果を検証結果ストアに書き込む。
 */
export function setupVerificationPipeline(
  options: {
    /** 検証範囲の方針 (デフォルト: `full`) */
    scope?: VerificationScope;
  } = {},
) {
  const presented = options.scope === "presented";
  /** 提示対象を絞り込むときの、Website Profile の選択に用いる言語 */
  const presentationOf = () =>
    presented ? { language: navigator.language } : undefined;
  /** 文書ごとの検証の世代。新しい検証が始まったら古い検証の結果は書き込まない */
  const generations = new Map<string, number>();
  let lastGeneration = 0;
  /** 進行中のオリジンごとの Site Profile の検証 */
  const siteProfiles = new Map<string, Promise<SettledSiteProfile>>();
  /**
   * 次の検証で、保持している Site Profile の結果を再利用せずに取得し直す
   * トップレベル文書
   *
   * NOTE: 再読み込みボタンでも、オリジンの結果は消さずに残す。取得し直しが
   * オリジンの結果を得ずに終わったら、ほかの文書がそれを使い続けられるよう戻す。
   * 印はオリジンでなく文書に付ける。同じオリジンの別の文書の検証が先に消費すると、
   * ボタンを押した文書が取得し直さないため
   */
  const refetching = new Set<string>();
  /** 進行中のレジストリの検証 */
  let registryVerification: Promise<RegistryEntry> | undefined;
  /**
   * レジストリの検証結果。Service Worker が起動し直しても、検証結果ストアにある
   * 結果を再利用できるうちは検証し直さない
   */
  const verifiedRegistry = async (): Promise<RegistryEntry> => {
    const stored = await getRegistryEntry();
    if (stored && isStillValid(stored, new Date())) return stored;
    registryVerification ??= getRegistry()
      .then(async (registry) => {
        const entry = withoutSources(await verifyRegistry(registry));
        // NOTE: サイドパネルが発信者の並びと取得経路を組み立てるためにも読む
        await setRegistryEntry(entry);
        return entry;
      })
      .finally(() => {
        registryVerification = undefined;
      });
    return registryVerification;
  };

  /** 文書の新しい検証を始め、その検証がまだ最新かを判定する関数を返す */
  const startGeneration = (documentId: string) => {
    const generation = ++lastGeneration;
    generations.set(documentId, generation);
    return () => generations.get(documentId) === generation;
  };

  const forget = (documentIds: string[]) => {
    for (const id of documentIds) {
      generations.delete(id);
      refetching.delete(id);
    }
  };

  /** Site Profile が取得し直された結果を無効にし、検証し直しを求める */
  const reverifyWithUpdatedSiteProfile = async (
    entry: SettledEntry,
    now: Date,
  ) => {
    const { tabId, frameId, documentId } = entry.subject;
    const reason = {
      type: InvalidationType.SiteProfileUpdated,
      title: "Site Profile used for verification was updated",
    };
    if (!(await setVerificationEntry(invalidate(entry, reason, now)))) return;
    verificationMessenger
      .sendMessage("resync", { documentId, force: false }, { tabId, frameId })
      .catch(() => {
        // 文書がすでに破棄されている
      });
  };

  /**
   * オリジンの Site Profile を用いて確定した結果と、文書だけに用いる Site Profile
   * の結果を用いて確定した結果を、検証し直させる
   *
   * 文書だけに用いる結果は破棄し、オリジンの結果を用いさせる。フレームにある文書は
   * 結果を無効にして検証し直しを求める。bfcache にある文書は結果を破棄し、復元
   * されたときに検証し直させる。
   */
  const invalidateSiteProfileUsers = async (origin: string) => {
    const usesSiteProfile = usesSiteProfileOf(origin);
    const bound = new Set(await removeDocumentSiteProfiles(origin));
    const affected = (entry: VerificationEntry): entry is SettledEntry =>
      entry.state === "settled" &&
      (bound.has(entry.subject.documentId) || usesSiteProfile(entry));
    forget(await removeCachedEntries(affected));
    const now = new Date();
    const users = (await listVerificationEntries()).filter(affected);
    await Promise.all(
      users.map((entry) => reverifyWithUpdatedSiteProfile(entry, now)),
    );
  };

  /**
   * 再利用できる保存済みの結果を得る
   * @param documentId 結果を用いるトップレベル文書
   * @param prefetched 取得し直した Site Profile。渡すと、これを入力とする結果だけを再利用する
   */
  const reusableSiteProfileOf = async (
    origin: string,
    documentId: string,
    language: string | undefined,
    prefetched?: FetchSiteProfileSuccess,
  ): Promise<SettledSiteProfile | undefined> => {
    const stored = await getSiteProfileEntryFor(origin, documentId);
    if (!isSiteProfileReusable(stored, new Date(), language)) return undefined;
    if (!prefetched) return stored;
    const digest = await digestOf(prefetched.result);
    return stored.digest === digest ? stored : undefined;
  };

  /**
   * 文書のオリジンの Site Profile を取得して検証する
   * @param prefetched 取得し直した Site Profile。渡すと、取得せずにこれを検証する
   * @returns 検証結果と、検証に用いた Site Profile のダイジェスト (取得できた場合)
   */
  const fetchAndVerifySiteProfile = async (
    destination: Destination,
    presentation: ReturnType<typeof presentationOf>,
    prefetched?: FetchSiteProfileSuccess,
  ) => {
    const registry = await verifiedRegistry();
    // NOTE: verifyFetchedWebsite に渡す関数の中で取得しない。DocumentUnreachable
    // が取得の失敗として確定し、文書が入れ替わっただけでオリジンの結果が失敗の
    // まま再利用される
    const fetched = prefetched ?? (await fetchSiteProfileOf(destination));
    const verification = await verifyFetchedWebsite(
      async () => {
        if (fetched instanceof Error) throw fetched;
        return fetched;
      },
      { verifiedRegistry: registry, presentation },
    );
    return {
      result: withoutSources(verification),
      digest:
        fetched instanceof Error ? undefined : await digestOf(fetched.result),
    };
  };

  /**
   * オリジンの Site Profile を取得し直して検証し、結果を書き込む
   * @param destination Site Profile を取得するトップレベル文書
   * @param prefetched 取得し直した Site Profile。渡すと、取得せずにこれを検証する
   */
  const refetchSiteProfile = async (
    destination: Destination,
    origin: string,
    presentation: ReturnType<typeof presentationOf>,
    prefetched?: FetchSiteProfileSuccess,
  ): Promise<SettledSiteProfile> => {
    // NOTE: 取得し直すあいだは、無効を経ずに検証中とする。オリジンの結果を
    // 得ずに終わったら、ほかの文書が用いている結果を失わないよう始める前の値に
    // 戻す。Service Worker の停止で残った verifying には戻さない
    const stored = await getSiteProfileEntry(origin);
    const previous = stored?.state === "verifying" ? undefined : stored;
    const startedAt = new Date().toISOString();
    await setSiteProfileEntry({ state: "verifying", origin, startedAt });
    try {
      const { result, digest } = await fetchAndVerifySiteProfile(
        destination,
        presentation,
        prefetched,
      );
      if (isSiteProfileUnanswered(result.errors?.[0])) {
        const entry: SettledSiteProfile = {
          state: "settled",
          origin,
          result,
          fetchedBy: destination.documentId,
        };
        await setDocumentSiteProfileEntry(destination, entry);
        await restoreSiteProfileEntry(origin, startedAt, previous);
        return entry;
      }
      const entry: SettledSiteProfile = {
        state: "settled",
        origin,
        result,
        ...(digest && { digest }),
      };
      await setSiteProfileEntry(entry);
      invalidateSiteProfileUsers(origin).catch((error: unknown) => {
        console.warn(
          `[verification] Failed to invalidate results using the Site Profile of ${origin}:`,
          error,
        );
      });
      return entry;
    } catch (error) {
      await restoreSiteProfileEntry(origin, startedAt, previous);
      throw error;
    }
  };

  /**
   * オリジンの Site Profile を検証する。同じオリジンの結果があれば再利用する
   * @param destination Site Profile を取得するトップレベル文書
   * @param prefetched 取得し直した Site Profile。渡すと、これを入力とする結果だけを再利用する
   */
  const verifySiteProfile = (
    destination: Destination,
    origin: string,
    prefetched?: FetchSiteProfileSuccess,
  ) => {
    const pending = siteProfiles.get(origin);
    const { documentId } = destination;
    if (pending && !prefetched && !refetching.has(documentId)) return pending;

    const verifying = (async (): Promise<SettledSiteProfile> => {
      // NOTE: 取得し直した Site Profile も、同じオリジンの検証の後に検証する。
      // 並行させると、先に取得した古い Site Profile の結果が後から保存されうる
      await pending?.catch(() => undefined);
      const presentation = presentationOf();
      const reusable =
        !refetching.delete(documentId) &&
        (await reusableSiteProfileOf(
          origin,
          destination.documentId,
          presentation?.language,
          prefetched,
        ));
      if (reusable) return reusable;

      return refetchSiteProfile(destination, origin, presentation, prefetched);
    })().finally(() => {
      if (siteProfiles.get(origin) === verifying) siteProfiles.delete(origin);
    });
    siteProfiles.set(origin, verifying);
    return verifying;
  };

  /**
   * トップレベル文書の検証に用いる、オリジンの Site Profile の検証結果を待つ
   *
   * NOTE: 進行中の検証は、同じオリジンの別の文書から Site Profile を取得している
   * ことがある。その文書から応答を得られないか、その文書が HTTP の応答を得られ
   * なければ、この文書に用いてよい結果を得るまで取得し直す。この文書から取得
   * すれば、結果はこの文書に用いてよいものになるか例外で終わるため、繰り返しは止まる
   */
  const siteProfileOfDocument = async (
    destination: Destination,
    origin: string,
  ): Promise<SettledSiteProfile> => {
    const site = await verifySiteProfile(destination, origin).catch(
      (error: unknown) => {
        if (
          error instanceof DocumentUnreachable &&
          error.documentId !== destination.documentId
        ) {
          return undefined;
        }
        throw error;
      },
    );
    return site &&
      (site.fetchedBy === undefined ||
        site.fetchedBy === destination.documentId)
      ? site
      : siteProfileOfDocument(destination, origin);
  };

  /**
   * 文書の側で見つからない発行者を探す Site Profile を得る
   *
   * 提示対象を絞り込むと、Site Profile の検証結果には Website Profile の検証に
   * 必要な発信者しか含まれない。CA の発行者などがそこにも文書にもなければ、
   * Site Profile を取り直して文書の検証で探す。取り直した Site Profile が検証結果の
   * 入力と異なれば、取得し直したものとして Site Profile を検証し直す。
   * @returns 文書の検証に用いる Site Profile の検証結果と、提示対象による絞り込み
   */
  const siteProfileForDocument = async (
    destination: Destination,
    origin: string,
    credentials: Pick<VerificationTarget, "ops" | "cas">,
    registry: RegistryEntry,
    site: SettledSiteProfile | undefined,
  ): Promise<{
    site?: SettledSiteProfile;
    presentation?: { siteProfile?: SiteProfile };
  }> => {
    if (!presented) return { site };
    const unchanged = { site, presentation: {} };
    if (!site?.result.status) return unchanged;
    const shared = sharedOriginatorsOf(registry, site);
    if (unresolvedIssuersOf(credentials, shared).length === 0) return unchanged;

    // NOTE: 取得できなければ、見つからない発行者の CA は検証に失敗する
    const fetched = await fetchSiteProfileOf(destination).catch(() => null);
    if (!fetched || fetched instanceof Error) return unchanged;
    const siteProfile = fetched.result;
    if ((await digestOf(siteProfile)) === site.digest) {
      return { site, presentation: { siteProfile } };
    }
    const updated = await verifySiteProfile(destination, origin, fetched);
    return {
      site: updated,
      presentation: updated.result.status ? { siteProfile } : {},
    };
  };

  /** same-document navigation で allowedUrl の評価結果が変われば結果を無効にする */
  const reevaluateAllowedUrl = async (documentId: string, url: string) => {
    const entry = await getVerificationEntry(documentId);
    if (entry?.state !== "settled") return;
    if (await isAllowedUrlConsistent(entry, url)) return;
    await setVerificationEntry(
      invalidate(
        entry,
        {
          type: InvalidationType.AllowedUrlChanged,
          title: "allowedUrl no longer matches the document URL",
        },
        new Date(),
      ),
    );
  };

  /**
   * 確定した結果を、現在の document's URL で再評価する
   *
   * NOTE: 検証のあいだの same-document navigation では、確定する前の結果を
   * 再評価できない
   * @param startUrl 検証を開始した時点の document's URL
   */
  const reevaluateSinceStart = async (
    { tabId, frameId, documentId }: Destination,
    startUrl: string,
  ) => {
    const current = await getFrame({ tabId, frameId, documentId }).catch(
      () => undefined,
    );
    if (current && current.url !== startUrl) {
      await reevaluateAllowedUrl(documentId, current.url);
    }
  };

  /** 確定した結果が用いた Site Profile の結果が、すでに置き換わったか */
  const isSiteProfileReplaced = async (
    entry: SettledEntry,
    site: SettledSiteProfile,
  ) => {
    const { origin, documentId } = entry.subject;
    const current = await getSiteProfileEntryFor(origin, documentId);
    const settled = current?.state === "settled";
    const unchanged =
      settled && current.result.verifiedAt === site.result.verifiedAt;
    // NOTE: 文書だけに用いる結果は、破棄されていれば、オリジンの結果がまだ
    // 確定していなくても置き換わったとする。破棄した時点では、この文書の検証は
    // 確定しておらず、検証し直す対象から漏れている
    if (site.fetchedBy !== undefined) return !unchanged;
    return usesSiteProfileOf(origin)(entry) && settled && !unchanged;
  };

  /**
   * 確定した結果を書き込み、検証のあいだの変化を確かめる
   *
   * NOTE: Site Profile を取得し直したときの無効化は、そのとき確定していた結果に
   * しか届かない。書き込んだ後に、検証に用いた Site Profile と比べて取りこぼさない
   * @param site 検証に用いた Site Profile の検証結果
   * @param startUrl 検証を開始した時点の document's URL
   */
  const recordSettled = async (
    destination: Destination,
    entry: SettledEntry,
    site: SettledSiteProfile | undefined,
    startUrl: string,
  ) => {
    const written = await setVerificationEntry(entry);
    if (written && site && (await isSiteProfileReplaced(entry, site))) {
      await reverifyWithUpdatedSiteProfile(entry, new Date());
      return;
    }
    await reevaluateSinceStart(destination, startUrl);
  };

  /**
   * 文書を検証して結果を書き込む
   * @param subject 検証対象の文書の識別。取得したクレデンシャルの URL で更新する
   */
  const verifyDocumentOf = async (
    destination: Destination,
    subject: VerificationSubject,
    trigger: Trigger,
    isCurrent: () => boolean,
  ) => {
    const { tabId, frameId, documentId } = destination;
    const isTopLevel = subject.frameType === "outermost_frame";
    // NOTE: 失敗は、文書の検証で結果を待つときに扱う
    if (isTopLevel) {
      siteProfileOfDocument(destination, subject.origin).catch(() => {});
    }

    const response = await verificationMessenger.sendMessage(
      "fetchDocumentCredentials",
      { documentId },
      { tabId, frameId },
    );
    const { ops, cas, opMeta, url, origin } = toDocumentCredentials(response);
    Object.assign(subject, { url, origin });
    const inputIdentity = await toInputIdentity({ ops, cas }, url);
    if (await canReuse(documentId, inputIdentity, trigger)) return;

    /** 古い検証でなければ書き込み、書き込めたかを返す */
    const record = async (entry: VerificationEntry) =>
      isCurrent() && (await setVerificationEntry(entry));
    if (!isTopLevel && ops.length === 0 && cas.length === 0) {
      await record({
        state: "settled",
        subject,
        credentials: toStoredCredentials({ ops, cas, opMeta }),
        result: emptyResult(url),
        inputIdentity,
      });
      return;
    }

    // NOTE: 書き込めない文書は結果を保持しないため、検証を打ち切る
    if (!(await record({ state: "unverified", subject }))) return;

    const credentials = {
      ops: ops.map(({ credential }) => credential),
      cas: cas.map(({ credential }) => credential),
    };
    await awaitInputDependencies(destination, credentials.cas);

    const started = await record({
      state: "verifying",
      subject,
      startedAt: new Date().toISOString(),
    });
    if (!started) return;

    const [registry, registryResult, verifiedSite] = await Promise.all([
      getRegistry(),
      verifiedRegistry(),
      isTopLevel
        ? siteProfileOfDocument(destination, subject.origin)
        : undefined,
    ]);
    const { site, presentation } = await siteProfileForDocument(
      destination,
      subject.origin,
      credentials,
      registryResult,
      verifiedSite,
    );
    // NOTE: allowedUrl は、入力スナップショットを取る検証の開始時点の
    // document's URL で評価する。取得した後の same-document navigation で変わりうる
    const startUrl = await verificationMessenger.sendMessage(
      "fetchDocumentUrl",
      { documentId },
      { tabId, frameId },
    );
    subject.url = startUrl;
    const result = await verifyDocument(
      {
        ...credentials,
        url: startUrl,
        frameType: subject.frameType,
        verifyIntegrity: DocumentIntegrityVerifier(destination),
      },
      {
        registry,
        shared: sharedOriginatorsOf(registryResult, site),
        presentation,
      },
    );

    if (!isCurrent()) return;
    const settled: SettledEntry = {
      state: "settled",
      subject,
      credentials: toStoredCredentials({ ops, cas, opMeta }),
      result: toStoredResult(result),
      inputIdentity: { ...inputIdentity, evaluatedUrl: startUrl },
    };
    await recordSettled(destination, settled, site, startUrl);
  };

  const verifyFrameDocument = async (
    destination: Destination,
    trigger: Trigger,
  ) => {
    const { tabId, frameId, documentId } = destination;
    const frame = await getFrame({ tabId, frameId, documentId });
    if (!frame) return;

    forget(
      await trackDocument(tabId, frameId, documentId, originOf(frame.url)),
    );
    const isCurrent = startGeneration(documentId);
    const subject: VerificationSubject = {
      tabId,
      frameId,
      parentFrameId: frame.parentFrameId,
      documentId,
      frameType: frame.frameType,
      url: frame.url,
      origin: originOf(frame.url),
    };

    try {
      await verifyDocumentOf(destination, subject, trigger, isCurrent);
    } catch (error) {
      // NOTE: 検証のあいだに文書が入れ替わったかフレームが取り除かれると、文書への
      // 要求が拒否されるか届かずに失敗する。いずれも想定内のため打ち切るだけにする
      const current = await chrome.webNavigation
        .getFrame({ tabId, frameId })
        .catch(() => null);
      if (!isCurrent() || current?.documentId !== documentId) return;
      console.error(
        `[verification] Failed to verify document ${documentId}:`,
        error,
      );
      await setVerificationEntry(incompleteEntry(subject, error));
    }
  };

  const run = (destination: Destination, trigger: Trigger = {}) => {
    verifyFrameDocument(destination, trigger).catch((error: unknown) => {
      console.error(
        `[verification] Failed to verify document ${destination.documentId}:`,
        error,
      );
    });
  };

  verificationMessenger.onMessage(
    "register",
    ({ sender }) => (sender as chrome.runtime.MessageSender).documentId,
  );

  /** メッセージの送り主の文書 */
  const destinationOf = (sender: unknown): Destination | undefined => {
    // NOTE: webextension-polyfill の型定義は documentId を持たない
    const { tab, frameId, documentId } = sender as chrome.runtime.MessageSender;
    if (tab?.id === undefined || frameId === undefined || !documentId) return;
    return { tabId: tab.id, frameId, documentId };
  };

  verificationMessenger.onMessage("documentChanged", ({ data, sender }) => {
    const destination = destinationOf(sender);
    if (destination) run(destination, data);
  });

  verificationMessenger.onMessage("inputChanged", async ({ sender }) => {
    const destination = destinationOf(sender);
    if (!destination) return;
    // NOTE: 検証し直す前に無効にする。確定した結果が残っていると、後から始まった
    // 再利用する検証がそれを再利用し、入力の変わった結果が残り続ける
    const entry = await getVerificationEntry(destination.documentId);
    if (entry?.state === "settled") {
      await setVerificationEntry(
        invalidate(
          entry,
          {
            type: InvalidationType.InputChanged,
            title: "Input of a verified target changed",
          },
          new Date(),
        ),
      );
    }
    run(destination, { force: true });
  });

  const onSameDocumentNavigation = ({
    documentId,
    url,
  }: chrome.webNavigation.WebNavigationTransitionCallbackDetails) => {
    if (documentId) void reevaluateAllowedUrl(documentId, url);
  };
  chrome.webNavigation.onHistoryStateUpdated.addListener(
    onSameDocumentNavigation,
  );
  chrome.webNavigation.onReferenceFragmentUpdated.addListener(
    onSameDocumentNavigation,
  );

  verificationMessenger.onMessage(
    "verifyTab",
    async ({ data: { tabId, force } }) => {
      const frames = await getAllFrames(tabId);
      if (force) {
        const top = frames.find(
          ({ frameType }) => frameType === "outermost_frame",
        );
        if (top) {
          refetching.add(top.documentId);
          await removeDocumentSiteProfileEntry(top.documentId);
        }
      }
      const resync = (targets: typeof frames) =>
        Promise.all(
          targets.map(({ frameId, documentId }) =>
            verificationMessenger
              .sendMessage("resync", { documentId, force }, { tabId, frameId })
              .then(
                () => true,
                () => false,
              ),
          ),
        );
      const reached = await resync(frames);
      const { status } = await chrome.tabs.get(tabId);
      const loading = status === "loading";

      // NOTE: 読み込みを終えても応えない文書には content script が入っていない
      // (拡張機能の起動と文書の読み込みが重なった場合など)。注入して求め直す
      const unreached = frames.filter((_, i) => !reached[i]);
      if (!loading && unreached.length > 0) {
        await injectContentScripts(
          tabId,
          unreached.map(({ frameId }) => frameId),
        );
        const retried = await resync(unreached);
        for (const [i, frame] of unreached.entries()) {
          reached[frames.indexOf(frame)] = retried[i] ?? false;
        }
      }

      return {
        reachable: frames.flatMap(({ documentId }, i) =>
          reached[i] ? [documentId] : [],
        ),
        loading,
      };
    },
  );

  chrome.tabs.onRemoved.addListener((tabId) => {
    void untrackTab(tabId).then(forget);
  });

  // NOTE: Service Worker が停止すると進行中の検証は失われる。確定していない
  // 文書に通知を求め、検証をやり直す。
  void listVerificationEntries().then((entries) => {
    for (const { state, subject } of entries) {
      if (state === "settled" || state === "invalidated") continue;
      verificationMessenger
        .sendMessage(
          "resync",
          { documentId: subject.documentId, force: false },
          { tabId: subject.tabId, frameId: subject.frameId },
        )
        .catch(() => {
          // 文書がすでに破棄されている
        });
    }
  });
}

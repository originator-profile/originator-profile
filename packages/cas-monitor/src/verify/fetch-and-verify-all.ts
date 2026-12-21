import {
  fetchCredentials,
  fetchSiteProfile,
} from "@originator-profile/presentation";
import { VerifiedOps, type Logger } from "@originator-profile/verify";
import dotenv from "dotenv";
import { decodeRegistry } from "../decode/decode-registry.js";
import { buildVerificationDocument, loadHtml } from "../fetch/fetch-html.js";
import {
  CasMonitorVerificationResult,
  CoreProfileIssuersDebugResult,
} from "../types.js";
import { runCasVerification } from "./cas-verification.js";
import { runOpsVerification } from "./ops-verification.js";
import { runSpVerification } from "./sp-verification.js";

dotenv.config();

/** 通知が発生しうる検証の段階 */
export type VerificationStage = "sp" | "ops" | "cas";

/** Site Profile の検証。取得に失敗していれば、そのエラーを返す */
async function verifySiteProfile(
  sp: Awaited<ReturnType<typeof fetchSiteProfile>>,
  registryOps: CoreProfileIssuersDebugResult,
  url: string,
  logger?: Logger,
) {
  return sp instanceof Error
    ? sp
    : await runSpVerification(sp.result, registryOps, url, logger);
}

export async function runVerificationPipeline(
  url: string,
  options: {
    /**
     * 検証する HTML。指定がなければ url から取得する。
     */
    html?: string;
    /**
     * 段階ごとの検証中の通知の出力先。collectProblems() のロガーを返すと、
     * 通知を発生箇所ごとに収集できる
     */
    loggerOf?: (stage: VerificationStage) => Logger | undefined;
  } = {},
) {
  const loggerOf = options.loggerOf ?? (() => undefined);
  const result: CasMonitorVerificationResult = {
    registryOpsResult: null,
    fetchHtmlResult: null,
    spResult: null,
    opsResult: null,
    casResult: null,
  };
  // REGISTRY_OPS を取得
  const registryOps = await decodeRegistry(process.env.REGISTRY_OPS ?? "");
  result.registryOpsResult = registryOps;
  if (registryOps instanceof Error) return result;

  // HTML の用意 (受け取っていなければ取得)
  const html = await loadHtml(url, options.html);
  result.fetchHtmlResult = html;
  if (html instanceof Error) return result;

  // Document の生成
  const doc = buildVerificationDocument(html, url);

  // SP/OPS/CAS の取得
  const sp = await fetchSiteProfile(doc);
  const { ops, cas } = await fetchCredentials(doc);

  const verifiedOps: VerifiedOps = [];

  // SP/OPS/CAS の検証
  const spResult = await verifySiteProfile(
    sp,
    registryOps,
    url,
    loggerOf("sp"),
  );
  result.spResult = spResult;
  if (!(spResult instanceof Error)) {
    verifiedOps.push(...spResult.originators);
  }
  if (!(ops instanceof Error)) {
    const opsResult = await runOpsVerification(
      ops.map((ops) => ops.credential),
      registryOps,
      loggerOf("ops"),
    );
    result.opsResult = opsResult;

    if (!(opsResult instanceof Error)) {
      verifiedOps.push(...opsResult);
    }
  } else {
    result.opsResult = ops;
  }

  if (!(cas instanceof Error)) {
    const casResult = await runCasVerification(
      cas.map((cas) => cas.credential),
      verifiedOps,
      url,
      doc,
      loggerOf("cas"),
    );
    result.casResult = casResult;
  } else {
    result.casResult = cas;
  }

  return result;
}

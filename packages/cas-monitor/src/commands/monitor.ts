import { Command, Flags } from "@oclif/core";
import { serializeIfError } from "@originator-profile/core";
import {
  collectProblems,
  type ProblemCollector,
} from "@originator-profile/verify";
import { diagnose } from "../check/error-check.js";
import { exitCodeOf, statusOf, type Status } from "../check/summary.js";
import type { Finding } from "../check/types.js";
import { parseInput } from "../cli/parser.js";
import { transformEndpoint } from "../fetch/fetch-html.js";
import { CasMonitorVerificationResult } from "../types.js";
import {
  runVerificationPipeline,
  type VerificationStage,
} from "../verify/fetch-and-verify-all.js";

/** 検証中の通知は判定結果に含めるため、標準出力には出さない */
const silent = { warn() {}, info() {} };

/** allowedUrl の評価に用いられる URL (runCasVerification と同じ変換) */
const evaluatedUrlOf = (url: string): string =>
  URL.canParse(url) ? transformEndpoint(url) : url;

function formatFinding(f: Finding) {
  return { ...f, detail: serializeIfError(f.detail) };
}

function formatResult(result: CasMonitorVerificationResult, logAll: boolean) {
  const output: Record<string, unknown> = {};

  for (const key of Object.keys(
    result,
  ) as (keyof CasMonitorVerificationResult)[]) {
    const value = result[key];

    // エラーの詳細は Finding で示すため、logAll の場合のみ表示
    if (value instanceof Error) {
      output[key] = logAll ? serializeIfError(value) : "NG";
      continue;
    }

    // null はそのまま表示
    if (value === null) {
      output[key] = null;
      continue;
    }

    // 成功時の挙動
    output[key] = logAll ? value : "OK";
  }

  return output;
}

export default class Monitor extends Command {
  static summary = "URL から CAS の検証を行う";
  static description = `\
指定した URL について
SP/OPS/CAS の検証を行います。`;
  static flags = {
    input: Flags.string({
      summary: "入力ファイルのパス (JSON 形式)",
      helpValue: "<filepath>",
      required: true,
    }),
    logAll: Flags.boolean({
      summary: "すべての検証結果を表示する",
      default: false,
    }),
    expiringWithinDays: Flags.integer({
      summary: "期限が近いとみなす日数",
      default: 30,
      min: 0,
    }),
  };
  async run(): Promise<void> {
    const { flags } = await this.parse(Monitor);

    const input = await parseInput(flags.input);
    const statuses: Status[] = [];

    for (const url of input.urls) {
      // 通知の発生箇所を判定に渡すため、段階ごとに収集する
      const collectors = {
        sp: collectProblems(silent),
        ops: collectProblems(silent),
        cas: collectProblems(silent),
      };
      // oxlint-disable no-await-in-loop
      const result = await runVerificationPipeline(url, {
        loggerOf: (stage) => collectors[stage].logger,
      });
      const problems = (
        Object.entries(collectors) as [VerificationStage, ProblemCollector][]
      ).flatMap(([stage, { warnings, info }]) =>
        [...warnings, ...info].map((problem) => ({ ...problem, stage })),
      );
      const findings = await diagnose(result, {
        url: evaluatedUrlOf(url),
        problems,
        expiringWithinDays: flags.expiringWithinDays,
      });
      // oxlint-enable no-await-in-loop
      const status = statusOf(findings);
      statuses.push(status);
      const output = formatResult(result, flags.logAll);
      // 通知は findings で示すため、元の通知は logAll の場合のみ表示
      const details = flags.logAll ? { problems } : {};
      this.log(
        JSON.stringify(
          {
            url,
            status,
            findings: findings.map(formatFinding),
            ...details,
            ...output,
          },
          null,
          2,
        ),
      );
    }

    process.exitCode = exitCodeOf(statuses);
  }
}

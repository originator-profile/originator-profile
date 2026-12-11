import type { Finding, Severity } from "./types.js";

/** URL ごとの状態。最も重い Finding の重大度。問題がなければ "ok" */
export type Status = Severity | "ok";

/** 重い順 */
const severities: Severity[] = ["critical", "major", "warning", "deprecation"];

export function statusOf(findings: Finding[]): Status {
  return (
    severities.find((severity) =>
      findings.some((f) => f.severity === severity),
    ) ?? "ok"
  );
}

/**
 * 終了コード
 *
 * - 2: いずれかの URL が critical
 * - 1: いずれかの URL が major
 * - 0: それ以外 (warning / deprecation は失敗として扱わない)
 */
export function exitCodeOf(statuses: Status[]): number {
  if (statuses.includes("critical")) return 2;
  if (statuses.includes("major")) return 1;
  return 0;
}

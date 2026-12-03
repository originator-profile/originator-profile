import { describe, expect, test } from "vitest";
import type { DecodedOps } from "./types";
import { opsClosureOf } from "./verify-ops-at";

/** 発行者の関係だけをもつ、復号済みの OP */
const op = (id: string, issuers: { pa?: string[]; wmp?: string[] } = {}) => ({
  core: { doc: { credentialSubject: { id } } },
  annotations: issuers.pa?.map((issuer) => ({ doc: { issuer } })),
  media: issuers.wmp?.map((issuer) => ({ doc: { issuer } })),
});

const decoded = (ops: ReturnType<typeof op>[]) => ops as unknown as DecodedOps;

describe("opsClosureOf", () => {
  test("PA・WMP の発行者を推移的にたどる", () => {
    const ops = decoded([
      op("dns:unrelated.example"),
      op("dns:originator.example", { pa: ["dns:certifier.example"] }),
      op("dns:certifier.example", { wmp: ["dns:authority.example"] }),
      op("dns:authority.example"),
    ]);
    expect(opsClosureOf(ops, ["dns:originator.example"])).toEqual([1, 2, 3]);
  });

  test("起点の OP ID のすべての要素を含める", () => {
    const ops = decoded([
      op("dns:originator.example"),
      op("dns:other.example"),
      op("dns:originator.example"),
    ]);
    expect(opsClosureOf(ops, ["dns:originator.example"])).toEqual([0, 2]);
  });

  test("入力に要素のない発行者でたどるのを止める", () => {
    const ops = decoded([
      op("dns:originator.example", { pa: ["dns:registry.example"] }),
    ]);
    expect(opsClosureOf(ops, ["dns:originator.example"])).toEqual([0]);
    expect(opsClosureOf(ops, ["dns:missing.example"])).toEqual([]);
  });

  test("発行者が循環していても止まる", () => {
    const ops = decoded([
      op("dns:a.example", { pa: ["dns:b.example"] }),
      op("dns:b.example", { pa: ["dns:a.example"] }),
    ]);
    expect(opsClosureOf(ops, ["dns:a.example"])).toEqual([0, 1]);
  });
});

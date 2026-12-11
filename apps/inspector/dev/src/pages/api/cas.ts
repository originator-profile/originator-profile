import { globSync } from "node:fs";
import path from "node:path";
import { sign, writeJson } from "./_utils";

export const prerender = false;

export async function POST(): Promise<Response> {
  const matches = globSync(path.join(import.meta.dirname, "_contents/*.json"));

  // <group>-*.json を <group>.json に結合するための配列
  const groupedCas = new Map<string, string[]>(
    ["cas-mixed", "cas-media"].map((group) => [group, []]),
  );

  for (const contentPath of matches) {
    const basename = path.basename(contentPath);

    // <group>-*.json は結合用に収集
    const group = [...groupedCas.keys()].find((group) =>
      basename.startsWith(`${group}-`),
    );
    if (group) {
      const content = await sign(contentPath, "ca");
      groupedCas.get(group)?.push(content);
      continue;
    }

    const targetPath = path.join("../../../public/examples", basename);
    const content = await sign(contentPath, "ca");
    await writeJson(targetPath, [content]);
  }

  // 結合した <group>.json を出力
  for (const [group, cas] of groupedCas) {
    if (cas.length > 0) {
      await writeJson(`../../../public/examples/${group}.json`, cas);
    }
  }

  return new Response("ok");
}

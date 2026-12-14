import { readFile, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import {
  fetchResource,
  STATIC_ORIGIN,
  type ReadResource,
} from "../targets/external.ts";
import { isInside } from "../utils/paths.ts";
import type { CaConfig } from "./config.ts";

export const builtPageUrl = (config: CaConfig, htmlFile: string): string =>
  new URL(
    relative(config.distDir, htmlFile)
      .split(sep)
      .map(encodeURIComponent)
      .join("/"),
    config.origins?.[0] ?? STATIC_ORIGIN,
  ).href;

export const readLocalResource =
  (config: CaConfig) =>
  async (src: string): Promise<ArrayBuffer | undefined> => {
    const url = new URL(src);
    if (url.origin !== STATIC_ORIGIN && !config.origins?.includes(url.origin)) {
      return undefined;
    }
    const path = resolve(
      config.distDir,
      `.${decodeURIComponent(url.pathname)}`,
    );
    if (!isInside(config.distDir, path)) {
      throw new Error(`Resource is outside distDir: ${src}`);
    }
    const [root, file] = await Promise.all([
      realpath(config.distDir),
      realpath(path),
    ]);
    if (!isInside(root, file)) {
      throw new Error(`Resource is outside distDir: ${src}`);
    }
    const bytes = await readFile(file);
    return Uint8Array.from(bytes).buffer;
  };

export const readBuiltResource = (config: CaConfig): ReadResource => {
  const readLocal = readLocalResource(config);
  return async (src) => (await readLocal(src)) ?? fetchResource(src);
};

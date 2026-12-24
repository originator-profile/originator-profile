import { cloudflare } from "@cloudflare/vite-plugin";
import { originatorProfile } from "@originator-profile/vite-plugin";
import { globSync, readFileSync } from "node:fs";
import { resolve } from "path";
import { defineConfig, loadEnv } from "vite";
import { localPorts } from "./serve-cases.ts";

export default defineConfig(({ mode }) => {
  const env = {
    ...loadEnv("development", ".", ""),
    ...loadEnv(mode, ".", ""),
    ...process.env,
  };

  // NOTE: 開発用の発行者のまま本番に配信しないよう、Cloudflare のビルドでは
  // CA サーバーの接続設定を必須にする
  if (env.WORKERS_CI && !env.CCSP_CONFIG) {
    throw new Error("CCSP_CONFIG is required to build the deployed demo page.");
  }

  /** デモページの発行者。CA サーバーの接続設定がなければ開発用の発行者を使う */
  const { issuer, signer, siteProfile } = env.CCSP_CONFIG
    ? {
        issuer: "dns:techdev.originator-profile.org",
        signer: {
          endpoint: env.CA_SERVER_ENDPOINT ?? "",
          ccspConfig: env.CCSP_CONFIG,
        },
        siteProfile: "./sp.json",
      }
    : {
        issuer: "dns:localhost",
        signer: env.SIGNING_KEY ?? "",
        siteProfile: "./sp.localhost.json",
      };

  const { originators } = JSON.parse(
    readFileSync(resolve(import.meta.dirname, siteProfile), "utf8"),
  ) as { originators: unknown[] };

  /** HTML の %KEY% を置き換える値 */
  const htmlConstants: Record<string, string> = {
    ISSUER: issuer,
    OPS: JSON.stringify(originators),
    BUILD_YEAR: String(new Date().getFullYear()),
    ...Object.fromEntries(
      Object.entries(localPorts).map(([siteProfileMode, port]) => [
        `SP_PORT_${siteProfileMode.toUpperCase()}`,
        String(port),
      ]),
    ),
  };

  return {
    base: "./",
    environments: {
      client: {
        build: {
          rolldownOptions: {
            input: {
              en: resolve(import.meta.dirname, "en/index.html"),
              "en/ad-iframe-demo": resolve(
                import.meta.dirname,
                "en/ad-iframe-demo.html",
              ),
              ja: resolve(import.meta.dirname, "ja/index.html"),
              "ja/ad-iframe-demo": resolve(
                import.meta.dirname,
                "ja/ad-iframe-demo.html",
              ),
              "examples/verify-link": resolve(
                import.meta.dirname,
                "examples/verify-link.html",
              ),
              ...Object.fromEntries(
                globSync(
                  ["en/cases/**/*.html", "ja/cases/**/*.html", "ads/*.html"],
                  { cwd: import.meta.dirname },
                ).map((path) => [
                  path.replace(/\.html$/, ""),
                  resolve(import.meta.dirname, path),
                ]),
              ),
            },
          },
        },
      },
    },
    plugins: [
      {
        name: "html-constants",
        // NOTE: CA の署名より前に置き換え、署名する HTML と配信する HTML を揃える
        transformIndexHtml: {
          order: "pre",
          handler: (html) =>
            html.replace(/%(\w+)%/g, (match, key: string) =>
              Object.hasOwn(htmlConstants, key) ? htmlConstants[key] : match,
            ),
        },
      },
      originatorProfile({
        issuers: { [issuer]: signer },
        wsp: { input: siteProfile },
      }),
      cloudflare(),
    ],
  };
});

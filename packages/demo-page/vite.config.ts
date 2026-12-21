import { cloudflare } from "@cloudflare/vite-plugin";
import { originatorProfile } from "@originator-profile/vite-plugin";
import { globSync } from "node:fs";
import { resolve } from "path";
import { defineConfig, loadEnv } from "vite";
import { localPorts } from "./serve-cases.ts";

export default defineConfig(({ mode }) => {
  const env = {
    ...loadEnv("development", ".", ""),
    ...loadEnv(mode, ".", ""),
    ...process.env,
  };

  /** HTML の %KEY% を置き換える値 */
  const htmlConstants: Record<string, string> = {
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
                globSync(["en/cases/**/*.html", "ja/cases/**/*.html"], {
                  cwd: import.meta.dirname,
                }).map((path) => [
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
        issuers: {
          "dns:demo.exp.originator-profile.org": env.SIGNING_KEY_DEMO ?? "",
          "dns:another-originator.exp.originator-profile.org":
            env.SIGNING_KEY_ANOTHER ?? "",
          "dns:ad.oprexpt.example": env.SIGNING_KEY_AD ?? "",
        },
      }),
      cloudflare(),
    ],
  };
});

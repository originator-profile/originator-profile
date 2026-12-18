import { cloudflare } from "@cloudflare/vite-plugin";
import { originatorProfile } from "@originator-profile/vite-plugin";
import { globSync } from "node:fs";
import { resolve } from "path";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = {
    ...loadEnv("development", ".", ""),
    ...loadEnv(mode, ".", ""),
    ...process.env,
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

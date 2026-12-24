import type { Plugin } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  formatBuildMode,
  formatBuildModeTitle,
} from "./src/components/environment/build-mode.js";

const pkg = await readFile(new URL("./package.json", import.meta.url))
  .then(String)
  .then(JSON.parse);

const base = {
  manifest_version: 3,
  name: "__MSG_extensionName__",
  description: "__MSG_extensionDescription__",
  version: pkg.version.split("-")[0],
  homepage_url: "https://originator-profile.org/",
  // NOTE: 実行中に書き換えないアイコン (icons, sidebar_action) はレベル2にする。
  // 検証の状態で書き換える action だけは、確定するまでの既定としてレベル1にする
  icons: {
    48: "icons/level-2-48x48.png",
    128: "icons/level-2-128x128.png",
  },
  default_locale: "en",
  action: {
    default_icon: {
      48: "icons/level-1-48x48.png",
      128: "icons/level-1-128x128.png",
    },
  },
  content_scripts: [
    {
      match_about_blank: true,
      matches: ["<all_urls>"],
      js: ["content-script.js"],
      run_at: "document_start",
    },
    {
      match_about_blank: true,
      matches: ["<all_urls>"],
      all_frames: true,
      js: ["content-script-all-frames.js"],
      run_at: "document_start",
    },
  ],
  web_accessible_resources: [
    {
      matches: ["<all_urls>"],
      resources: [
        "content-script/iframe.js",
        "main.css",
        "flags/*",
        "index.html",
        "*.map",
      ],
    },
  ],
  host_permissions: ["<all_urls>"],
  permissions: ["activeTab", "scripting", "webNavigation", "storage"],
};

const chromium = {
  ...base,
  minimum_chrome_version: "122",
  permissions: [...base.permissions, "sidePanel"],
  version_name: pkg.version,
  background: {
    service_worker: "background.js",
  },
  side_panel: { default_path: "index.html" },
};

const firefox = {
  ...base,
  browser_specific_settings: {
    gecko: {
      id: "lens@originator-profile.org",
      strict_min_version: "153.0",
      data_collection_permissions: {
        required: ["none"],
      },
    },
    gecko_android: {},
  },
  background: {
    page: "background.html",
  },
  sidebar_action: {
    default_panel: "index.html",
    default_title: "__MSG_extensionName__",
    default_icon: {
      48: "icons/level-2-48x48.png",
      128: "icons/level-2-128x128.png",
    },
    open_at_install: false,
  },
};

export default function esbuildPluginManifest({
  target,
  mode = "production",
}: {
  /** Target browser */
  target: string;
  /** Build mode */
  mode?: string;
}): Plugin {
  const targetManifest = {
    chromium,
    "firefox-desktop": firefox,
  }[target];

  if (!targetManifest) {
    throw new Error(`Unsupported target: ${target}`);
  }

  const manifest = {
    ...targetManifest,
    name: formatBuildModeTitle(mode, targetManifest.name),
    description: formatBuildMode(mode, targetManifest.description),
  };

  return {
    name: "plugin:manifest",
    setup(build) {
      const dist = build.initialOptions.outdir ?? ".";
      build.onEnd(async () => {
        await writeFile(
          path.join(dist, "manifest.json"),
          JSON.stringify(manifest, null, 2),
        );
      });
    },
  };
}

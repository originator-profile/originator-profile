/**
 * ケースページを Site Profile の状態ごとのオリジンでローカルに配信する
 *
 * 本番ではホスト名で分けるオリジンを、ローカルではポートで分ける。ビルド結果を
 * 状態ごとに wrangler dev で配信し、Worker には状態を変数で渡す。
 *
 * 使い方: pnpm preview:cases
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { SiteProfileMode } from "./worker/index.ts";

// NOTE: ローカルのポートはここを唯一の出所とする。CA の allowedUrl は http を
// localhost にしか許さないため、サブドメインではなくポートでオリジンを分ける。
// vite.config.ts が、ケース一覧 (cases/index.html) とトップページのリンクに注入する
export const localPorts = {
  valid: 4173,
  none: 4174,
  invalid: 4175,
  error: 4176,
} as const satisfies Record<SiteProfileMode, number>;

function serve(mode: SiteProfileMode, port: number): ChildProcess {
  return spawn(
    "wrangler",
    [
      "dev",
      ["--config", "dist/demo_exp/wrangler.json"],
      ["--port", String(port)],
      ["--var", `SITE_PROFILE_MODE:${mode}`],
      // NOTE: 同じ状態ディレクトリと inspector のポートを複数のインスタンスで
      // 使うと、2 つ目以降の起動が失敗する
      ["--persist-to", `.wrangler/state-${mode}`],
      ["--inspector-port", "0"],
      "--show-interactive-dev-session=false",
    ].flat(),
    { cwd: import.meta.dirname, stdio: "inherit" },
  );
}

if (import.meta.main) {
  const children = Object.entries(localPorts).map(([mode, port]) =>
    serve(mode as SiteProfileMode, port),
  );
  for (const child of children) {
    child.on("exit", (code) => {
      // 1 つでも止まれば、残りも止めて終える
      if (code) process.exitCode = code;
      for (const other of children) other.kill();
    });
  }
  console.log(
    `ケース一覧: http://localhost:${localPorts.valid}/ja/cases/ http://localhost:${localPorts.valid}/en/cases/`,
  );
}

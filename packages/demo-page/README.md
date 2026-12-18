# demo-page

[Originator Profile](https://docs.originator-profile.org/) の OPS / CAS / Site Profile を含むデモページです。Cloudflare Workers ( https://demo.exp.originator-profile.org/ ) にデプロイされます。

## セットアップ

```bash
pnpm install
```

## 開発

```bash
pnpm dev
```

http://localhost:5173/ にアクセスしてデモページを閲覧できます。

## ビルド・プレビュー

```bash
pnpm build
pnpm preview
```

http://localhost:4173/en/ もしくは http://localhost:4173/ja/ でビルド結果を確認できます。

## 署名鍵

| 環境         | 鍵の供給元                  | 説明                                 |
| ------------ | --------------------------- | ------------------------------------ |
| ローカル開発 | `.env.development`          | `web-ext/e2e` と共通のサンプル署名鍵 |
| 本番ビルド   | Cloudflare Build の環境変数 | 各 issuer の本番秘密鍵               |

本番用の署名鍵は Cloudflare ダッシュボードの Build 設定で環境変数として設定してください。

| 環境変数名            | 対応する issuer                                     |
| --------------------- | --------------------------------------------------- |
| `SIGNING_KEY_DEMO`    | `dns:demo.exp.originator-profile.org`               |
| `SIGNING_KEY_ANOTHER` | `dns:another-originator.exp.originator-profile.org` |
| `SIGNING_KEY_AD`      | `dns:ad.oprexpt.example`                            |

## デプロイ

```bash
npx wrangler login
npx wrangler whoami  # wrangler.toml の account_id と一致することを確認
npx wrangler deploy  # pnpm build 後に実行
```

## ビルド時署名

`@originator-profile/vite-plugin` がビルド時に以下を実行します:

- `sp.json` 内の未署名 WSP を署名し `/.well-known/sp.json` に出力
- HTML 内の `<script type="application/ca-set+json">` を署名済み CAS に変換

### Site Profile (`sp.json` → `/.well-known/sp.json`)

`sp.json` は [Site Profile](https://docs.originator-profile.org/en/opb/site-profile/) の入力ファイルです。

- `originators`: 署名済み OPS（パススルー）
- `sites`: 未署名 [UnsignedWebsiteProfile](https://github.com/originator-profile/originator-profile/blob/main/packages/model/src/unsigned-website-profile.ts) の配列（en/ja）

### Content Attestation Set (`<script type="application/ca-set+json">`)

各 HTML には未署名 [UnsignedContentAttestation](https://github.com/originator-profile/originator-profile/blob/main/packages/model/src/content-attestation/unsigned-content-attestation.ts) の配列が埋め込まれています。

- `image.content`: ローカル画像パス → `digestSRI` を計算
- `ExternalResourceTargetIntegrity.content`: ローカルファイルパス → `integrity` を計算
- `BasicTarget`: ビルド時に HTML DOM から `integrity` を計算

## ケースページ（`{en,ja}/cases/`）

Site Profile と CA の状態の組み合わせごとに、拡張機能の表示を確かめるためのページです。入口は `/{lang}/cases/` のケース一覧で、行が CA の状態、列が Site Profile の状態の表から各ページを開けます。

### Site Profile の状態はオリジンで分ける

拡張機能はトップレベル文書のオリジンの `/.well-known/sp.json` を見るため、Site Profile の状態はオリジンごとにしか変えられません。同じ Worker を次のオリジンに割り当て、Worker が `/.well-known/sp.json` の応答を切り替えます。

| Site Profile | 本番                                         | ローカル         | `/.well-known/sp.json`                                   |
| ------------ | -------------------------------------------- | ---------------- | -------------------------------------------------------- |
| 有効         | `demo.exp.originator-profile.org`            | `localhost:4173` | そのまま返す                                             |
| なし         | `demo-sp-none.exp.originator-profile.org`    | `localhost:4174` | 404                                                      |
| 検証失敗     | `demo-sp-invalid.exp.originator-profile.org` | `localhost:4175` | そのまま返す（allowedOrigin に含まれないため検証に失敗） |
| 取得エラー   | `demo-sp-error.exp.originator-profile.org`   | `localhost:4176` | 500                                                      |

CA の `allowedUrl` は http を `localhost` にしか許さないため、ローカルではサブドメインではなくポートでオリジンを分けます。ケースページの CA の `allowedUrl` には、上の 4 つの本番オリジンと `http://localhost:*/*` を列挙します。

### CA の無効は配信時の改ざんで作る

`<page>-tampered.html` へのリクエストには、Worker が `<page>` の `[data-demo-tamper]` を HTMLRewriter で書き換えて返します。

- 要素: 本文を `data-demo-tamper` 属性の値に置き換える
- `iframe`: `src` を `-tampered.html` のページに差し替える

CA の対象（`TextTargetIntegrity`）のハッシュ値が一致しなくなるので、CA の検証に失敗します。

### ローカルで確かめる

`pnpm dev` では vite-plugin が Site Profile を返すため、オリジンによる切り替えは確かめられません。ビルドしたうえで、ポートごとに `wrangler dev` を起動します。`--local-upstream` を付けないと、Worker が受け取る URL のホストが `wrangler.toml` の routes のものに置き換わります。また、`--persist-to` と `--inspector-port` を分けないと、2 つ目以降の起動が失敗します。

```bash
pnpm build
for port in 4173 4174 4175 4176; do
  npx wrangler dev -c dist/demo_exp/wrangler.json --port $port \
    --local-upstream localhost:$port --inspector-port $((port + 5000)) \
    --persist-to .wrangler/state-$port &
done
```

http://localhost:4173/ja/cases/ からケース一覧を開けます。

## プロジェクト構成

```
demo-page/
├── en/index.html              # 英語ページ（未署名 CAS を含む）
├── ja/index.html              # 日本語ページ（未署名 CAS を含む）
├── {en,ja}/cases/             # Site Profile と CA の状態別のケースページ
├── examples/verify-link.html # リンク先確認のデモ
├── sp.json                    # 未署名 Site Profile（originators + sites）
├── public/
│   ├── images/                # 画像アセット
│   ├── ads/                   # 広告デモ用 HTML
│   └── ops/                   # ケースページが参照する OPS
├── worker/index.ts            # Cloudflare Worker（言語リダイレクト、画像 CORS、Site Profile の切り替え、改ざん）
├── vite.config.js             # Vite 設定
├── wrangler.toml              # Cloudflare Workers 設定
└── .env.development           # 開発用署名鍵
```

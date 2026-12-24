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

## 発行者と署名

環境変数 `CCSP_CONFIG` の有無で、デモページの発行者と署名の方法が変わります。

| 環境         | 発行者                               | 署名の方法                        | Site Profile の入力 |
| ------------ | ------------------------------------ | --------------------------------- | ------------------- |
| ローカル開発 | `dns:localhost`                      | `.env.development` の開発用署名鍵 | `sp.localhost.json` |
| 本番ビルド   | `dns:techdev.originator-profile.org` | CA サーバー                       | `sp.json`           |

ローカル開発のページを検証するには、`dns:localhost` の OP を同梱した開発用ビルドの拡張機能を使います。

本番ビルドの環境変数は、Cloudflare ダッシュボードの Build 設定で設定してください。
`CCSP_CONFIG` がないと、Cloudflare でのビルドは失敗します。

| 環境変数名           | 説明                                                                               |
| -------------------- | ---------------------------------------------------------------------------------- |
| `CA_SERVER_ENDPOINT` | CA サーバーのエンドポイント URL                                                    |
| `CCSP_CONFIG`        | CA サーバーの認証情報。形式は [CA Client の README](../ca-client/README.md) を参照 |

### Site Profile を更新する

`sp.json` は CA サーバーで作成した Site Profile です。OPS と署名済みの WSP を含みます。
OP や WSP の期限が切れる前に、CA サーバーで作成し直して置き換えてください。
WSP の `allowedOrigin` には `https://demo.exp.originator-profile.org` だけを指定します。

### CA を追加する

CA サーバーは未登録の CA ID を受け付けません。
CA を追加したら、仮の CA ID を付けて次のコマンドを実行し、CA サーバーが採番した CA ID に書き換えます。
指定したファイルの CA はすべて新しく登録されるため、追加したファイルだけを指定してください。

```bash
pnpm --filter "@originator-profile/ca-client..." build
CA_SERVER_ENDPOINT=... CCSP_CONFIG=... pnpm register-cas ja/cases/example.html
```

## デプロイ

```bash
npx wrangler login
npx wrangler whoami  # wrangler.toml の account_id と一致することを確認
npx wrangler deploy  # pnpm build 後に実行
```

## ビルド時署名

`@originator-profile/vite-plugin` がビルド時に以下を実行します:

- Site Profile の入力ファイルを `/.well-known/sp.json` に出力 (未署名の WSP は署名する)
- HTML 内の `<script type="application/ca-set+json">` を署名済み CAS に変換

### Site Profile (`/.well-known/sp.json`)

入力ファイルは [Site Profile](https://docs.originator-profile.org/en/opb/site-profile/) の形式です。

- `originators`: 署名済み OPS（パススルー）。HTML 内の `%OPS%` にも埋め込む
- `sites`: 署名済み WSP（パススルー）、または未署名 [UnsignedWebsiteProfile](https://github.com/originator-profile/originator-profile/blob/main/packages/model/src/unsigned-website-profile.ts) の配列（en/ja）

### Content Attestation Set (`<script type="application/ca-set+json">`)

各 HTML には未署名 [UnsignedContentAttestation](https://github.com/originator-profile/originator-profile/blob/main/packages/model/src/content-attestation/unsigned-content-attestation.ts) の配列が埋め込まれています。`issuer` の `%ISSUER%` は、ビルド時にデモページの発行者に置き換えます。

- `image.content`: ローカル画像パス → `digestSRI` を計算
- `ExternalResourceTargetIntegrity.content`: ローカルファイルパス → `integrity` を計算
- `BasicTarget`: ビルド時に HTML DOM から `integrity` を計算

## ケースページ（`{en,ja}/cases/`）

Site Profile と CA の状態の組み合わせごとに、拡張機能の表示を確かめるためのページです。入口は `/{lang}/cases/` のケース一覧で、行が CA の状態、列が Site Profile の状態の表から各ページを開けます。

### Site Profile の状態はオリジンで分ける

拡張機能はトップレベル文書のオリジンの `/.well-known/sp.json` を見るため、Site Profile の状態はオリジンごとにしか変えられません。同じ Worker を次のオリジンに割り当て、Worker が `/.well-known/sp.json` の応答を切り替えます。

| Site Profile | 本番                                         | `/.well-known/sp.json`                                   |
| ------------ | -------------------------------------------- | -------------------------------------------------------- |
| 有効         | `demo.exp.originator-profile.org`            | そのまま返す                                             |
| なし         | `demo-sp-none.exp.originator-profile.org`    | 404                                                      |
| 検証失敗     | `demo-sp-invalid.exp.originator-profile.org` | そのまま返す（allowedOrigin に含まれないため検証に失敗） |
| 取得エラー   | `demo-sp-error.exp.originator-profile.org`   | 500                                                      |

CA の `allowedUrl` は http を `localhost` にしか許さないため、ローカルではサブドメインではなくポートでオリジンを分けます。ポートは `serve-cases.ts` の `localPorts` で決め、Worker には状態を変数 `SITE_PROFILE_MODE` で渡します。ケースページの CA の `allowedUrl` には、上の 4 つの本番オリジンと `http://localhost:*/*` を列挙します。

### CA の無効は配信時の改ざんで作る

`<page>-tampered.html` へのリクエストには、Worker が `<page>` の `[data-demo-tamper]` を HTMLRewriter で書き換えて返します。

- 要素: 本文を `data-demo-tamper` 属性の値に置き換える
- `iframe`: `src` を `-tampered.html` のページに差し替える

CA の対象（`TextTargetIntegrity`）のハッシュ値が一致しなくなるので、CA の検証に失敗します。

### ローカルで確かめる

`pnpm dev` では vite-plugin が Site Profile を返すため、オリジンによる切り替えは確かめられません。次のコマンドでビルドし、Site Profile の状態ごとのオリジンで配信します。

```bash
pnpm preview:cases
```

起動時に表示される URL からケース一覧を開けます。

## プロジェクト構成

```
demo-page/
├── en/index.html              # 英語ページ（未署名 CAS を含む）
├── ja/index.html              # 日本語ページ（未署名 CAS を含む）
├── {en,ja}/cases/             # Site Profile と CA の状態別のケースページ
├── examples/verify-link.html # リンク先確認のデモ
├── ads/                       # リンク先確認のデモの広告（未署名 CAS を含む）
├── sp.json                    # 本番の Site Profile（CA サーバーで作成）
├── sp.localhost.json          # ローカル開発の Site Profile
├── public/
│   ├── images/                # 画像アセット
│   └── ads/                   # 広告デモ用の画像と HTML
├── worker/index.ts            # Cloudflare Worker（言語リダイレクト、画像 CORS、Site Profile の切り替え、改ざん）
├── serve-cases.ts             # ケースページをローカルで配信する起動スクリプト
├── register-cas.ts            # CA を CA サーバーに登録するスクリプト
├── vite.config.ts             # Vite 設定
├── wrangler.toml              # Cloudflare Workers 設定
└── .env.development           # 開発用署名鍵
```

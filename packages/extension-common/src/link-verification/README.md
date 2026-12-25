# link-verification

広告のリンク先が、その広告の宣言する発信者のサイトかを確認する

広告に「遷移先はこの OP」と書かせ、遷移が完了した時点で遷移先サイトが署名で証明する
OP ID と突き合わせる。一致しなければ警告ページへ差し替える。

## 設置する側

### 広告

広告に 3 つを設置する。

```html
<!-- 遷移先として宣言する OP ID -->
<script type="application/opmeta+json">
  { "targetopid": "dns:advertiser.example" }
</script>

<!-- 広告主・媒体社の Originator Profile Set -->
<script type="application/op-set+json">
  [{ "core": "eyJ...", "media": ["eyJ...", "eyJ..."] }]
</script>

<!-- 広告であることの Content Attestation Set -->
<script type="application/ca-set+json">
  ["eyJ..."]
</script>

<a href="https://advertiser.example/lp" target="_top">広告</a>
```

CAS のうち `credentialSubject.type` が `OnlineAd` または `Advertorial` のものを
広告 CA として扱い、その `issuer` を広告主の OP ID とする。

> **Note**\
> CAS は複数の CA を置けるが、広告 1 つにつき広告 CA は 1 つを想定している。
> [detect-ad-click.ts](./detect-ad-click.ts) の `getAdCaIssuer` は先頭の広告 CA で
> 打ち切る。

### 遷移先サイト

遷移先が Site Profile (`sp.json`) を設置し、その Website Profile の `issuer` が
自身の OP ID になる。**署名の検証を通過した Website Profile だけを照合に使う。**
未署名の `sp.json` で `matched` を作れてしまうため
([verification.ts](./verification.ts))。

## 判定

| status         | 意味                                                |
| -------------- | --------------------------------------------------- |
| `matched`      | 検証済み WSP の `issuer` が `targetopid` と一致した |
| `mismatched`   | 検証は通ったが一致しない                            |
| `missing_opid` | 遷移先に Site Profile がない                        |
| `error`        | Site Profile の検証に失敗した                       |
| `none`         | まだ検証していない                                  |

照合は [matching.ts](./matching.ts) の `isMatched` が
`sites.some((wsp) => wsp.issuer === expectedOpId)` でおこなう。

## 扱う 3 つの組織

いずれも `OrgRef { id, name }`。`id` は OP ID、`name` は Web Media Profile から
解決した組織名で、解決できなければ `undefined`。

| 値                 | 何者か                                    | 出所                                                                |
| ------------------ | ----------------------------------------- | ------------------------------------------------------------------- |
| `source`           | リンク元コンテンツを表明した組織          | リンク元の OPS のうち、広告 CA の issuer に対応する WMP             |
| `expectedOperator` | `targetopid` が表明する、期待される運営者 | リンク元の OPS のうち、`targetopid` に対応する WMP                  |
| `actualOperator`   | 遷移先サイトが署名で示す、実際の運営者    | 遷移先の検証済み Website Profile の `issuer` と、それに対応する WMP |

**判定に使うのは `expectedOperator.id` と `actualOperator.id` だけ**である。
組織名は警告ページと詳細情報の表示にのみ使う。

`expected` と `actual` は「誰が主張しているか」で分かれる。リンク元が言っている
運営者と、遷移先が自ら示している運営者である。署名検証の有無は現状この軸に重なって
いるが、名前の根拠にはしていない。`source` と `expectedOperator` を検証済みの結果と
照合できるようになれば重ならなくなるためである。

> **Note**\
> `source` と `expectedOperator` は、リンク元ページが自ら埋め込んだ値を復号した
> だけで署名を検証していない。ページを支配している側は任意の組織名を名乗れるため
> 自称値として扱うこと。バッジ更新などで既に検証済みの結果と照合できるようにする
> のが望ましいが、現状はその経路がない。

> **Note**\
> OP ID と突き合わせる相手は WMP の `credentialSubject.id` である。`issuer` は OP の
> 発行者 (レジストラ) を指すため全 OP で同じ値になり、広告 CA の issuer とも
> `targetopid` とも一致しない。

`actualOperator` の名前も WMP から取る。Website Profile の `credentialSubject`
はサイトの属性で、その `name` はサイト名、`id` はサイトの URL である。運営者は
`issuer` が指す OP の側にある。WMP が言語ごとに複数あるときは
`@originator-profile/core` の `selectByLocale` で選ぶ。

## 実装

| ファイル                                                  | 役割                                                        |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| [detect-ad-click.ts](./detect-ad-click.ts)                | 全フレームで広告リンクのクリックを検知し `adClicked` を送る |
| [background.ts](./background.ts)                          | Service Worker のイベント配線                               |
| [handlers.ts](./handlers.ts)                              | クリックの受理と、遷移完了時の検証・警告リダイレクト        |
| [verification.ts](./verification.ts)                      | 遷移先の検証と `LinkVerificationResult` の組み立て          |
| [matching.ts](./matching.ts)                              | OP ID の照合と運営者の解決                                  |
| [new-tab-matcher.ts](./new-tab-matcher.ts)                | クリックと新規タブの対応付け                                |
| [state.ts](./state.ts)                                    | タブごとの検証状態 (`chrome.storage.session` に永続化)      |
| [events.ts](./events.ts) / [messaging.ts](./messaging.ts) | 拡張機能内メッセージ                                        |

アプリ側は 2 つを呼ぶ。

```ts
// 全フレームのコンテンツスクリプト
import { setupAdClickDetection } from "@originator-profile/extension-common/content-script";
setupAdClickDetection();

// Service Worker
import { setupBackground } from "@originator-profile/extension-common/background";
setupBackground({
  buildWarningUrl: (params) =>
    `${chrome.runtime.getURL("index.html")}#/warning?${params.toString()}`,
  // ...
});
```

### 流れ

1. 広告リンクのクリックを検知し、`targetopid` と組織名を Service Worker へ送る
   (`adClicked`)
2. Service Worker がリンクのあるタブに検証待ち状態を紐付ける。リンクが新規タブを
   開いたら (`chrome.webNavigation.onCreatedNavigationTarget`)、その新規タブにも渡す。
   どちらの通知が先に届いても、同じタブの同じフレームのものどうしを対応付ける。
   新規タブを開いたリンクが元タブも遷移させたときは、両方のタブを検証する。クリックより
   先に始まっていた元タブの遷移は、広告と無関係なので検証しない
3. `chrome.webNavigation.onCompleted` で遷移先を検証する。アドレスバー入力・戻る/進む・
   リロードなど手動操作による遷移は `onCommitted` で検証待ちを解除する
4. `matched` でなければ `chrome.scripting.executeScript` で警告ページへ差し替える

### 警告ページ

URL の search params で渡す
([warning-params.ts](../utils/warning-params.ts))。警告ページの場所はアプリごとに
異なるため `buildWarningUrl` で組み立てる。

| パラメータ                                | 内容                                |
| ----------------------------------------- | ----------------------------------- |
| `destinationUrl`                          | 警告対象の遷移先 URL                |
| `reason`                                  | 警告理由                            |
| `sourceOrg` / `expectedOrg` / `actualOrg` | それぞれの組織名                    |
| `sourceUrl`                               | リンク元ページの URL (戻るボタン用) |
| `isNewTab`                                | 新規タブで開かれたか                |

## 既知の限界

クリックから 10 秒を過ぎて始まった遷移は、広告リンクによるものとみなさず検証しない。
新規タブも開いたクリックでは、元タブの遷移は 1 秒を過ぎると検証しない。

広告が `window.open()` を呼んだ後、クリックの処理が 1 秒を超えて続くと、開いた
新規タブを検証しない。クリックの通知が届いた後に複数のタブを開くと、2 つめからは
検証しない。

新規タブを開きながら元タブも遷移するリンクは、どちらが広告の遷移先かを区別できない。
一方が正規のページでも、もう一方と同じく検証し、OP ID が一致しなければ警告する。

遷移先の Site Profile の検証結果は、照合を始めたときのトップレベル文書のオリジンの
ものを待つ。待つあいだに同じオリジンの別の文書に入れ替わったら、その文書に用いる
結果を待つ。別のオリジンの文書に入れ替わっても (遷移先からのリダイレクトなど)、
照合を始めたときのオリジンの結果で照合する。照合に用いる材料を、照合の途中で
変えないためである。

照合の結果は、履歴のナビゲーションで復元するために、タブごとに URL をキーとして
保持する。Site Profile を取得できなかったことによる不一致も保持し、同じ URL へ
戻ったときに復元する。取得できなかったのが一時的な通信の失敗や遷移による取り消し
であっても、復元した結果は取得し直さない。

> **Note**\
> MV3 chrome.webNavigation, chrome.scripting, chrome.storage API 必須

```json
{
  "manifest_version": 3,
  "host_permissions": ["<all_urls>"],
  "permissions": ["scripting", "webNavigation", "storage"]
}
```

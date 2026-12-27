# Yomu PDF 開発ガイド

Chrome への導入と基本操作は [README](../README.md#導入方法) を参照してください。以下のコマンドは、クローンしたリポジトリのルート（`package.json` がある場所）で実行します。

## 主なファイル

拡張機能のコードはすべて [`extension/`](../extension/) にあります。

| 場所 | 役割 |
| --- | --- |
| [`manifest.json`](../extension/manifest.json)・[`bg.js`](../extension/bg.js) | 拡張機能の定義とアイコンをクリックしたときの処理 |
| [`viewer.mjs`](../extension/viewer.mjs)・[`reader.mjs`](../extension/reader.mjs) | ファイルの読み込み、表示モードの切り替え、ページ描画、印刷 |
| [`document.mjs`](../extension/document.mjs)・[`layout.mjs`](../extension/layout.mjs)・[`flow.mjs`](../extension/flow.mjs) | PDF の解析、行末や段・ページをまたぐ文の復元、翻訳順の制御 |
| [`autoterms.mjs`](../extension/autoterms.mjs)・[`terms.mjs`](../extension/terms.mjs) | 論文ごとの用語抽出、文脈に沿った訳語の選択、手入力の用語集との統合 |
| [`translate.mjs`](../extension/translate.mjs)・[`quality.mjs`](../extension/quality.mjs) | 英日翻訳、用語集の適用、訳文の検査、文体の調整 |
| [`typeset.mjs`](../extension/typeset.mjs) | 訳文の配置、数式の描画、確認が必要な段落の表示 |
| [`preferences.mjs`](../extension/preferences.mjs)・[`storage.mjs`](../extension/storage.mjs) | 保存設定とブラウザ内のデータ管理 |
| [`vendor/pdfjs/`](../extension/vendor/pdfjs/) | PDF.js 本体、フォント、文字マップなどの同梱ファイル |

`extension/` の編集後は `chrome://extensions/` で Yomu PDF を再読み込みし、ビューアーを開き直します。ビルドは不要です。

## 構成と構文のチェック

Node.js 20 以上で実行できます。npm パッケージのインストールは不要です。

```sh
node scripts/check.mjs
```

[チェック用スクリプト](../scripts/check.mjs) がマニフェスト、権限、保存設定の初期値、同梱ファイル、JavaScript の構文と参照先を検査します。成功すると末尾に `package checks passed.` と表示されます。

## 翻訳処理のテスト

Node.js だけで実行できます。

```sh
node --test tests/autoterms.test.mjs tests/translation.test.mjs
```

[`translation.test.mjs`](../tests/translation.test.mjs) は、行末のハイフン処理、段・ページをまたぐ文、用語の表記ゆれ、数式や引用の復元、数値・単位・否定表現の照合、再翻訳と原文への切り替えを検証します。訳文の候補をテスト側で指定するため、同じ誤訳を再現して処理を確認できます。

[`autoterms.test.mjs`](../tests/autoterms.test.mjs) は、抽出するページの選び方、キーワードと略語の定義、複数形やハイフンの揺れ、手入力の優先、訳語の選択とキャッシュの区別を検証します。

### 自動用語集の処理順

1. 翻訳開始時に最大 32 ページのレイアウトを解析します。抽出するページは表示位置に依存しません。隣接する段やページにまたがる文はつないでから数えます。
2. キーワードと正式名称・略語の組を優先し、繰り返し現れる語句を加えて最大 24 件に絞ります。手入力の語句は候補から除きます。同じ略語に異なる定義があれば、いずれかの正式名称に固定することは避けます。
3. 本文に用例がある場合は対象の語句を引用符で囲んで文ごと翻訳し、訳語を一つだけ切り出せるか調べます。判別できなければ、キーワードや略語を添えた短い表現で試します。訳語を取得できなかった候補はスキップします。
4. 手入力の用語集と統合した後で、段落のキャッシュを照合し、表示ページから翻訳します。照合用ハッシュには適用する用語と訳語も含めます。自動用語集とその修正内容は、開いている PDF のメモリ上だけで管理します。

## ブラウザでのテスト

Node.js 20 以上と npm を使います。初回はテスト用の依存関係とブラウザをダウンロードします。以下のコマンドは、[Playwright](https://playwright.dev/docs/browsers) が取得したブラウザの実行ファイルのパスを環境変数 `CHROME_FOR_TESTING` に設定します。

### Windows（PowerShell）

```powershell
npm.cmd ci --ignore-scripts
npx.cmd playwright-core install --no-shell chromium
$env:CHROME_FOR_TESTING = node -p "require('playwright-core').chromium.executablePath()"
npm.cmd test
```

### macOS・Linux（bash / zsh）

```sh
npm ci --ignore-scripts
npx playwright-core install --no-shell chromium
export CHROME_FOR_TESTING="$(node -p 'require("playwright-core").chromium.executablePath()')"
npm test
```

- 同じターミナルで再実行するときは最後のコマンドだけで済みます。ターミナルを開き直したときは、環境変数の設定から実行してください。
- 手元の [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) を使う場合は、ブラウザのダウンロードを省き、その実行ファイルのパスを `CHROME_FOR_TESTING` に指定できます。

`npm test` は翻訳処理のテストと[ブラウザテスト](../tests/privacy.test.mjs)の両方を実行します。ブラウザテストは一時プロファイルとメモリ上で生成した PDF を使い、オフラインで動作します。PDF の読み込み、訳文と用語集の保存・削除、複数タブ間の設定反映、「要確認」の段落への移動と保存対象からの除外を確認します。自動用語集については、訳語の変更や除外、再翻訳、抽出中の PDF 切り替え、異なる用語集の訳文が混ざらないことも検証します。

### Chrome 内蔵モデルでの確認

自動テストでは翻訳モデルをテスト用に置き換えています。訳文の自然さや処理時間を調べるときは、通常の Chrome で訳文の保存をオフにし、同じ PDF と用語集で結果を比較します。

まず手入力欄を空にして、次の英文を含む PDF を「対訳」で開きます。

> We measured the leaf area index (LAI) at each site. Leaf area index was correlated with wood density. The LAI decreased in September.

画面下部の「用語 ○ 件」を押し、`leaf area index` の訳が 2 か所でそろい、略語の `LAI` が残ることを確認します。一覧で訳語を変更し、「用語を反映して再翻訳」で両方の訳が変わることを確認します。別の PDF を開いたときに修正内容が持ち越されないことも確認してください。

次に、手入力の用語集に `site=調査地点` を登録して、次の英文を含む PDF を開きます。

> The samples were collected at three sites in northern Japan. The sample size increased from 40 to 60, but accuracy did not improve.

複数形の `sites` に指定した訳語が使われているか、地点数が 3 のままか、標本数の変化が 40 から 60 の順か、精度が改善しなかったという否定が保たれているかを確認します。自動チェックは語順や意味のすべてを判定できません。

## 配布用 ZIP の作成

次のコマンドは、現在のコミットに含まれる `extension/` の内容だけを `YomuPDF.zip` に書き出します。未コミットの変更は含まれません。

```sh
git -c core.autocrlf=false archive --format=zip --prefix=YomuPDF/ --output=YomuPDF.zip HEAD:extension
```

展開すると `YomuPDF/manifest.json` が作成されます。動作確認では、この `manifest.json` を直接含む `YomuPDF` フォルダを Chrome に読み込んでください。

手元の PDF や翻訳結果は `extension/` の外に置いてください。`data/`、`outputs/`、PDF、ZIP は [Git の除外設定](../.gitignore) に含まれています。

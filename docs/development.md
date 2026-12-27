# Yomu PDF 開発ガイド

Chrome への導入と基本操作は [README](../README.md#導入方法) を参照してください。以下のコマンドは、クローンしたリポジトリのルート（`package.json` がある場所）で実行します。

## 主なファイル

拡張機能のコードはすべて [`extension/`](../extension/) にあります。

| 場所 | 役割 |
| --- | --- |
| [`manifest.json`](../extension/manifest.json)・[`bg.js`](../extension/bg.js) | 拡張機能の定義とアイコンをクリックしたときの処理 |
| [`viewer.mjs`](../extension/viewer.mjs)・[`reader.mjs`](../extension/reader.mjs) | ファイルの読み込み、表示モードの切り替え、ページ描画、印刷 |
| [`document.mjs`](../extension/document.mjs)・[`layout.mjs`](../extension/layout.mjs) | PDF の解析、段落の抽出、翻訳順の制御 |
| [`translate.mjs`](../extension/translate.mjs)・[`terms.mjs`](../extension/terms.mjs) | 英日翻訳と用語集の適用 |
| [`preferences.mjs`](../extension/preferences.mjs)・[`storage.mjs`](../extension/storage.mjs) | 保存設定とブラウザ内のデータ管理 |
| [`vendor/pdfjs/`](../extension/vendor/pdfjs/) | PDF.js 本体、フォント、文字マップなどの同梱ファイル |

`extension/` の編集後は `chrome://extensions/` で Yomu PDF を再読み込みし、ビューアーを開き直します。ビルドは不要です。

## 構成と構文のチェック

Node.js 20 以上で実行できます。npm パッケージのインストールは不要です。

```sh
node scripts/check.mjs
```

[チェック用スクリプト](../scripts/check.mjs) がマニフェスト、権限、保存設定の初期値、同梱ファイル、JavaScript の構文と参照先を検査します。成功すると末尾に `package checks passed.` と表示されます。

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

[テスト](../tests/privacy.test.mjs) は一時プロファイルとメモリ上で生成した PDF を使い、オフラインで動作します。PDF の読み込み、訳文と用語集の保存・削除、複数タブ間の設定反映を確認します。翻訳モデルはテスト用に置き換えるため、実際の翻訳結果や速度は通常の Chrome で確認してください。

## 配布用 ZIP の作成

次のコマンドは、現在のコミットに含まれる `extension/` の内容だけを `YomuPDF.zip` に書き出します。未コミットの変更は含まれません。

```sh
git -c core.autocrlf=false archive --format=zip --prefix=YomuPDF/ --output=YomuPDF.zip HEAD:extension
```

展開すると `YomuPDF/manifest.json` が作成されます。動作確認では、この `manifest.json` を直接含む `YomuPDF` フォルダを Chrome に読み込んでください。

手元の PDF や翻訳結果は `extension/` の外に置いてください。`data/`、`outputs/`、PDF、ZIP は [Git の除外設定](../.gitignore) に含まれています。

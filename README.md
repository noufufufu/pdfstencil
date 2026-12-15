# PDFStencil

**PDFStencil** is a PDF parsing tool and runtime library that abstracts PDF drawing operations and text positions into a hierarchical **layout tree (Box tree)**, enabling structured data extraction (JSON / CSV) via declarative stencil definitions (JSON).

Instead of relying on hardcoded coordinates, it reconstructs structural elements (`page`, `vbox`, `hbox`, `table`, `tr`, `td`, `text`, `line`, etc.) from rulings, borders, whitespace, and grid snapping—making extraction rules resilient to variable row counts, multi-page splits, and minor layout shifts.

> [!NOTE]
> This project was created for use in another project and is currently a **prototype**. APIs and stencil definition schemas are subject to change without notice.

## Features

- **Layout Abstraction Engine (`src/layout/`)**: Converts text, line, and rectangle primitives extracted via `pdfjs-dist` into a layout tree through grid snapping, ruling/frame detection, whitespace splitting, and adjacent joining.
- **Declarative Stencil Definitions (`src/stencil.js`, `src/treeQuery.js`)**: Selects nodes with XPath-like tree queries (e.g., `/page#2..end//table/tr[td[1]="Shipping"]/td[2]`, `||` short-circuit fallback), supports regex extraction and automatic number/date parsing, and evaluates `computed`, `validations`, and `transform` via **JSONata**.
- **Interactive Stencil Editor UI (`src/index.html`)**: Inspect rendered PDF pages, layout trees, and highlighted node bounds in the browser while authoring and verifying stencil rules.
- **Batch Extraction Client (`src/client.html` / `dist/pdfstencil-client.html`)**: Process multiple PDFs at once with automatic rule matching, validation, and combined JSON / CSV export.
- **ESM Runtime Library (`dist/pdfstencil-runtime.js`)**: Import `runStencil`, `runBestStencil`, and related utilities directly from other projects (TypeScript `.d.ts` definitions included).

---

## 概要 (日本語)

**PDFStencil** は、PDF の描画命令とテキスト配置を階層的な**レイアウト構造（Box ツリー）へ抽象化**し、宣言的なステンシル定義（JSON）によって構造化データ（JSON / CSV）を抽出する解析ツール・ランタイムライブラリです。

座標のハードコードに頼らず、罫線・枠・余白・グリッドスナップから `page` / `vbox` / `hbox` / `table` / `tr` / `td` / `text` / `line` といった構造を復元するため、明細行数の増減や複数ページまたぎ、微妙な座標ズレのある帳票 PDF に対して安定した抽出ルールを記述できます。

> [!NOTE]
> 本プロジェクトは他のプロジェクトで利用するために作成したもので、現段階では**プロトタイプ**です。API やステンシル定義の仕様は予告なく変更される場合があります。

### 主な特徴

- **レイアウト抽象化エンジン (`src/layout/`)**: `pdfjs-dist` から抽出した文字・線分・矩形プリミティブを、グリッドスナップ・罫線/枠検出・余白分割・隣接結合のパイプラインでレイアウト木に変換します。
- **宣言的ステンシル定義 (`src/stencil.js`, `src/treeQuery.js`)**: XPath ライクなツリークエリ、正規表現切り出し、数値/日付（和暦含む）の自動型変換に加え、**JSONata** による `computed`（算出）・`validations`（検算）・`transform`（出力変換）に対応します。
- **インタラクティブ編集 UI (`src/index.html`)**: ブラウザ上で PDF 描画・レイアウト木・ノード領域を確認しながらステンシル定義を作成・検証できます。
- **バッチ抽出クライアント (`src/client.html` / `dist/pdfstencil-client.html`)**: 複数 PDF を一括処理し、ルール自動判定・検算・結合 JSON / CSV 書き出しを行えます。
- **ESM ランタイムライブラリ (`dist/pdfstencil-runtime.js`)**: 他プロジェクトから `runStencil` / `runBestStencil` 等を直接 import して利用できます（型定義付き）。

---

## Requirements

- Node.js `>= 22.13.0`

## Getting Started

```bash
npm install
```

### Development Server

```bash
npm run dev
```

- Stencil Editor UI: `http://localhost:5173/`
- Batch Extraction Client: `http://localhost:5173/client.html`

Background start/stop helper scripts (port `5174`) are also available:

```bash
npm run start-server
npm run stop-server
```

### Build

```bash
npm run build
```

Generates all build artifacts under `dist/` in a single command:

| Output | Description |
|---|---|
| `dist/index.html`, `dist/client.html`, `dist/assets/*`, `dist/pdf-assets/*` | Editor UI & Batch Client (Vite multi-page build) |
| `dist/pdfstencil-runtime.js`, `dist/pdfstencil-runtime.d.ts` | ESM runtime library & TypeScript definitions |
| `dist/pdfstencil-client.html` | Standalone compact single-HTML batch client (`pdfjs-dist` loaded via CDN) |

Individual build targets are also available via `npm run build:app`, `npm run build:runtime`, and `npm run build:client`.

### Tests

```bash
npm test
```

- `npm run test:stencil` — Unit tests for type parsing, tree queries, stencil evaluation, and JSONata helpers
- `npm run test:client` — Tests for batch export, CSV formatting, and rule match scoring
- `npm run test:layout -- <fixture-dir-or-file>` — Layout tree snapshot regression tests (skipped if target directory does not exist)
- `npm run test:sample -- --dir=<sample-dir>` — Batch corpus verification against external sample PDFs (skipped if target directory does not exist)

## Library Usage

Pass a `PDFDocumentProxy` opened with `pdfjs-dist` and a stencil rule JSON object:

```js
import { getDocument } from 'pdfjs-dist'
import { runStencil, runBestStencil } from 'pdfstencil'

const doc = await getDocument({ data: pdfBytes }).promise

// Run with a single stencil rule
const result = await runStencil(doc, stencilRule)
console.log(result.extracted, result.transformed, result.validations)

// Automatically pick the best matching rule from candidates
const best = await runBestStencil(doc, [
  { id: 'formatA', rule: ruleA },
  { id: 'formatB', rule: ruleB },
])
```

Since `package.json` defines `prepare: "npm run build:runtime"`, you can install directly from GitHub:

```bash
npm install github:noufufufu/pdfstencil
```

## License

[MIT](./LICENSE)

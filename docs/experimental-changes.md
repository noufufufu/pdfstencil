# `experimental` ブランチ変更まとめ

- **対象範囲**: `main`（`5eb7e0e`）→ `experimental`（`2b866a1`）
- **作業期間**: 2026-12-18 02:14 〜 23:06（計 14 コミット、27 ファイル変更、+3,345 / -303 行）
  - 深夜帯（02:14〜02:29）：デバッグ UI・表の幾何拡張・空白 BB・段落統合の土台づくり（4 コミット）
  - 夕方〜夜（18:42〜23:06）：空間リズム概念・Repeat/Group・表検出リファクタ・グリッド候補 UI・枠線／矩形／パス結合のエッジケース解消（10 コミット）

---

## 1. 主な変更トピック

### A. パイプライン可視化・切り分けデバッグ UI（`de99057`, `1c44b25`, `75c3425`）
- **[pipeline.js](file:///d:/dev/pdfstencil-exp/src/layout/pipeline.js)** を新設し、レイアウト解析の各ステップ（`1a`〜`4c`）と簡略化オプションを個別に ON/OFF・「ここまで」実行できる構成に整備。
- **[LayoutDebugPanel.vue](file:///d:/dev/pdfstencil-exp/src/LayoutDebugPanel.vue)** / **[SimplifyDebugPanel.vue](file:///d:/dev/pdfstencil-exp/src/SimplifyDebugPanel.vue)** を追加し、概略 View・ツリーと連動して段階ごとの変化を追えるようにした（スクロール不具合も `75c3425` で修正）。
- **貫通空白 BB（`gap` ノード）** を VBox（水平空白行）・HBox（垂直空白列）で生成できるようにし、ツリーおよび [SnapPreview.vue](file:///d:/dev/pdfstencil-exp/src/SnapPreview.vue) 上で表示トグルできるようにした（`1c44b25`）。
- 概念メモ [layout-redefinition-concept.md](file:///d:/dev/pdfstencil-exp/docs/layout-redefinition-concept.md) を追加。`vite.config.js` の静的アセットコピーも修正。

### B. 空間リズム概念の抽出と段落統合・反復グループ化（`5a7ec62`, `a2236a1`）
- **分割後のテキスト段落統合（`5a7ec62`）**: [textBlocks.js](file:///d:/dev/pdfstencil-exp/src/layout/textBlocks.js) に `mergeTextParagraphs` を追加し、VBox 分割後に残った複数行テキストをギャップのリズム差に基づいて段落 `Text` へ再統合。
- **空間概念モジュール [rhythm.js](file:///d:/dev/pdfstencil-exp/src/layout/rhythm.js) の新設（`a2236a1`）**:
  - `groupByAnchor`（揃え軸クラスタリング）・`splitRuns`（ギャップ段差による連続ラン分割）・`findPeriodicGroups`（周期 1〜4・3 回以上反復する規則的パターンの検出）・`median` を汎用概念として抽出。
  - [textBlocks.js](file:///d:/dev/pdfstencil-exp/src/layout/textBlocks.js) の揃え軸・ラン分割ロジックも `rhythm.js` ベースへ統合。
- **反復グループ抽出 [repeats.js](file:///d:/dev/pdfstencil-exp/src/layout/repeats.js) の新設（`a2236a1`）**:
  - 確定した VBox 内で 3 回以上繰り返す構造を 2 層（`repeat > group`）として切り抜く `4b repeatGroups` を追加（例: `a19.pdf` → `Repeat (5件) > group#1..5`）。
  - [treeQuery.js](file:///d:/dev/pdfstencil-exp/src/treeQuery.js)（`STRUCTURAL_KINDS`）・[stencilTree.js](file:///d:/dev/pdfstencil-exp/src/stencilTree.js)（`apply-as-array` 自動生成）・[Box.js](file:///d:/dev/pdfstencil-exp/src/layout/Box.js)・[style.css](file:///d:/dev/pdfstencil-exp/src/style.css) を `repeat` / `group` 対応。

### C. 表検出（Table）の強化・幾何拡張・透明な 1 行枠結合（`de99057`, `c566edb`, `8e8ee60`, `ddd85d7`）
- **Table 幾何拡張 & 結晶化 2 パス（`de99057`）**: [tableExpand.js](file:///d:/dev/pdfstencil-exp/src/layout/tableExpand.js) を新設し、列幾何に沿って表領域を拡張したうえで結晶化 2 パスを再構築する処理を追加。
- **最適 Table ラン選択へのリファクタ（`c566edb`, `8e8ee60`）**: [horizontalBoxes.js](file:///d:/dev/pdfstencil-exp/src/layout/horizontalBoxes.js) の上から貪欲な 1 パス表検出を `analyzeCell` → `selectTableRuns`（`共有境界数 × 行数` 優先・先頭の大きな縦ギャップ除外）→ `buildTableCell / buildHBoxCell` へ刷新。上の 2 列行（例: `format3.pdf` の合計金額行）が下の 5 列明細表を奪う問題を解消し、冗長コードも整理（-112 行）。
- **1 行枠（`frame` / `rect`）の透過的な列揃え（`ddd85d7`）**: 背景帯や枠で包まれたヘッダー行・ストライプ行（例: `format21.pdf` の `項目/数量/単位` 帯、`format3.pdf` の `単価/小計` 帯）について、内側の列ギャップが上下の Table 列境界と一致するときのみ透過的に結合できるよう改善（素の列境界がない独立枠同士の誤結合防止ガード付き）。

### D. グリッド別切り出し候補（バリアント）UI（`3881d4b`, `359b377`, `e5bfcf4`）
- [index.js](file:///d:/dev/pdfstencil-exp/src/layout/index.js) に `summarizeLayoutStructure` / `collectGridVariants` を追加。
- 各 `gridSize`（0〜5pt）の解析結果を **Table 形状（`rows×cols:td総数`）・Repeat 件数・表外の HBox 数** のシグネチャで比較し、構造が同じ `gridSize` を最小グリッド 1 件へ畳み込んだうえで、構造が変化する境界だけをツールバーのチップ（`.grid-variant-chip`）として [PdfPage.vue](file:///d:/dev/pdfstencil-exp/src/PdfPage.vue) に表示。

### E. 幾何エッジケースの根本解消（`fdda38b`, `50f0aba`, `2b866a1`）
- **枠線結合の許容誤差緩和と多重線統合（`fdda38b`）**: [frames.js](file:///d:/dev/pdfstencil-exp/src/layout/frames.js)
  - `lineRuns` で 0 幅潰れやアンチエイリアス由来の密着多重太線を同一トラックへ和集合統合し、同軸 `<= 1pt` 割れを接続。
  - `connectRuns` の角交差許容を `PT.SAME_BOUNDS` (2pt) へ緩和（`format26.pdf` の孤立左縦線解消）、`findFrameCandidates` で内法 `<= 2pt` の極小ノイズ枠を除外、`absorbBorderLines` で枠の `edges` に含まれる多重太線を確実に吸収（`format3.pdf` 等の回帰を防止）。
- **枠線つき矩形（`rect`）の中心線 BB 化（`50f0aba`）**: [primitives.js](file:///d:/dev/pdfstencil-exp/src/primitives.js)
  - 2D 矩形（`rect`）ではストローク幅（`±dx, ±dy`）を BB に膨張させず中心線を論理境界とすることで、隣接セル同士が線幅ぶん重複して VBox / HBox / Table 分割が止まる問題（`ro-naji21.pdf` の 5×10 マス×2）を解消（1D 罫線 `rule` は線幅を維持）。
- **アウトラインパス結合の雪だるま縦膨張・枠跨ぎ防止（`2b866a1`）**: [joinAdjacent.js](file:///d:/dev/pdfstencil-exp/src/layout/joinAdjacent.js) / [index.js](file:///d:/dev/pdfstencil-exp/src/layout/index.js)
  - `joinPathsOnBottom` に `WeakMap` ベースの元単一パス高さ上限（`baseH * 1.25`）と最大起点高さ（`36pt`）・横長小行の吸収禁止・`crossesVerticalSeparator`（枠／縦罫線跨ぎ禁止）を導入し、イラスト部品が雪だるま式にページ下半分を串刺しにする暴走（`per-rika_p100.pdf`）を解消。

### F. テスト拡充
- **[rhythm.test.mjs](file:///d:/dev/pdfstencil-exp/test/rhythm.test.mjs)** を新設（14 テストケース、`package.json` に `test:rhythm` 追加）。
  - 空間リズム（`groupByAnchor` / `splitRuns` / `findPeriodicGroups`）、`repeat > group` 抽出、最適 Table 選択、グリッド候補畳み込み、1 行枠の透過結合、枠線の角 2pt／多重太線、中心線 `rect`、アウトライン `path` 結合の縦膨張抑止をすべて自動回帰テスト化。

---

## 2. コミット一覧（時系列）

| コミット | 時刻 (2026-12-18) | 概要 |
|---|---|---|
| `de99057` | 02:14 | レイアウト／簡略化デバッグパネル、Table 幾何拡張、静的アセットコピー修正 |
| `1c44b25` | 02:15 | 貫通空白 BB（水平・垂直 gap）と表示切替トグル追加 |
| `5a7ec62` | 02:16 | 分割後のギャップ認識テキスト段落統合を追加 |
| `75c3425` | 02:29 | レイアウトデバッグパネルの縦スクロール修正 |
| `a2236a1` | 18:42 | 空間リズム概念（`rhythm.js`）と周期的反復 `repeat > group` 抽出を追加 |
| `c566edb` | 19:25 | フラット HBox 裁断後の最適 Table ラン選択へリファクタ |
| `8e8ee60` | 19:32 | 冗長な `flatHBoxCell` 抽出を削除して HBox/Table 選択を簡素化 |
| `3881d4b` | 19:52 | Table/Repeat 構造が変化するグリッド候補チップ UI を追加 |
| `359b377` | 20:56 | グリッド候補に Table 内構造・HBox 変化を反映し最小グリッドを表示 |
| `e5bfcf4` | 21:01 | グリッド候補シグネチャを Table 形状＋表外 HBox 数へ整理 |
| `ddd85d7` | 21:27 | 1 行 `frame`/`rect` と隣接 Table 列の透過結合を実装 |
| `fdda38b` | 22:02 | `frames.js` の線分連結・角交差の許容緩和と多重太線統合 |
| `50f0aba` | 22:21 | `primitives.js` の枠線つき `rect` をストローク中心線 BB 化 |
| `2b866a1` | 23:06 | `joinPathsOnBottom` の縦雪だるま膨張と境界跨ぎを防止 |

---

## 3. 検証状況（最終コミット `2b866a1` 時点）

- **ユニットテスト**: `test/rhythm.test.mjs` (14/14)・`test/stencil.test.mjs` (11/11)・`test/client-export.test.mjs` すべて PASS
- **サンプルコーパス**: `test/sample-corpus.test.mjs --format-only` にて `dmc-pdf`（20件）・`uber-pdf`（40件）の全検算 PASS
- **ビルド**: `vite build` / `build-runtime-lib.mjs` / `build-client-html.mjs` すべて成功
- **実ブラウザ確認**: `a19.pdf` / `format3.pdf` / `format21.pdf` / `format26.pdf` / `ro-naji11.pdf` / `ro-naji21.pdf` / `per-rika_p100.pdf` で構造改善・回帰なしを確認

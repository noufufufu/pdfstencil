/**
 * レイアウト切り分け（buildLayout）と簡略化（snap）のパイプライン定義。
 * 新しいルールを追加するときは、ここにステップ定義を 1 エントリ足し、
 * buildLayout / snap.js 側で options.<key> を参照するだけでデバッグパネルにも自動反映される。
 */

export const LAYOUT_STEP_GROUPS = [
  { id: 'preprocess', label: '1. 前処理' },
  { id: 'extract', label: '2. 構造抽出' },
  { id: 'divide', label: '3. 階層・分割' },
  { id: 'finalize', label: '4. 仕上げ' },
]

export const LAYOUT_STEPS = [
  {
    key: 'joinAdjacent',
    step: '1a',
    group: 'preprocess',
    label: '隣接結合',
    description: '近接する文字片・非細線パスを横方向に結合（千切れた文字の復元）',
    defaultEnabled: true,
  },
  {
    key: 'joinSingles',
    step: '1b',
    group: 'preprocess',
    label: '均等割付結合',
    description: '1文字ずつ等間隔に離れた同一フォント文字列を結合',
    defaultEnabled: true,
  },
  {
    key: 'thickLines',
    step: '1c',
    group: 'preprocess',
    label: '太線分類・統合',
    description: '細長い矩形・パスを罫線（太線）として分類し連続線へ連結',
    defaultEnabled: true,
  },
  {
    key: 'quantize',
    step: '1d',
    group: 'preprocess',
    label: '座標スナップ適用',
    description: 'グリッド > 0 のとき簡略化スナップを適用し、太線再統合・文字再結合を実施',
    defaultEnabled: true,
  },
  {
    key: 'textBlocks',
    step: '2a',
    group: 'extract',
    label: 'テキストブロック化',
    description: '揃え軸（左/右/中央）に沿った縦の連続文字列をテキストブロック化',
    defaultEnabled: true,
  },
  {
    key: 'frames',
    step: '2b',
    group: 'extract',
    label: '枠線検出 (frame)',
    description: '太線・罫線・矩形から枠線（frame）を構築',
    defaultEnabled: true,
  },
  {
    key: 'resolveFrameBorders',
    step: '2c',
    group: 'extract',
    label: '枠線境界の正規化',
    description: '枠線に使われた元の罫線・境界を整理（枠線検出が ON のとき有効）',
    defaultEnabled: true,
    dependsOn: 'frames',
  },
  {
    key: 'containment',
    step: '3a',
    group: 'divide',
    label: '包含ツリー構築',
    description: '矩形・枠線が内包する要素を親子関係へネスト',
    defaultEnabled: true,
  },
  {
    key: 'verticalBoxes',
    step: '3b',
    group: 'divide',
    label: '縦分割 (VBox)',
    description: 'Y方向の重なり帯から VBox / cell へ分割',
    defaultEnabled: true,
  },
  {
    key: 'horizontalBoxes',
    step: '3c',
    group: 'divide',
    label: '横分割 (HBox)',
    description: 'セル内の横ギャップから HBox へ分割',
    defaultEnabled: true,
  },
  {
    key: 'tables',
    step: '3d',
    group: 'divide',
    label: '表検出 (Table)',
    description: '連続行の共通ギャップから Table（tr / td）を構築',
    defaultEnabled: true,
  },
  {
    key: 'stagedHBox',
    step: '3e',
    group: 'divide',
    label: '段階的 HBox 二分割',
    description: '横ギャップが複数あるとき最大ギャップで 2 分割し、左右で VBox を先に試みる',
    defaultEnabled: true,
    dependsOn: 'horizontalBoxes',
  },
  {
    key: 'expandTables',
    step: '3f',
    group: 'divide',
    label: 'Table 幾何拡張',
    description: '絶対座標・ベースライン基準で Table の左右に隣接する欠け列を吸着する',
    defaultEnabled: true,
    dependsOn: 'tables',
  },
  {
    key: 'tableCrystallize',
    step: '3g',
    group: 'divide',
    label: 'Table 結晶化 2パス',
    description: '幾何拡張された Table を不可分な箱として固定し、分割を 1 回やり直す',
    defaultEnabled: true,
    dependsOn: 'expandTables',
  },
  {
    key: 'gapBoxes',
    step: '3h',
    group: 'divide',
    label: '空白 BB 生成 (gap)',
    description: 'VBox の帯間（空白行）と HBox の列間（空白列）を貫通空白 BB として保持する',
    defaultEnabled: true,
  },
  {
    key: 'mergeParagraphs',
    step: '4a',
    group: 'finalize',
    label: '空白込み段落統合',
    description: '確定 VBox 内で空白行（gap）のリズムと貫通余白から連続テキスト行を段落（text）へ統合',
    defaultEnabled: true,
  },
  {
    key: 'repeatGroups',
    step: '4b',
    group: 'finalize',
    label: '規則的リピート・グループ',
    description: '確定 VBox 内の空白行（gap）リズムと構造の周期性（3回以上）から repeat > group を抽出',
    defaultEnabled: true,
  },
  {
    key: 'centeredRows',
    step: '4c',
    group: 'finalize',
    label: '中央揃え行',
    description: '左右に均等な余白を持つ単独文字列を「行（中央ぞろえ）」化',
    defaultEnabled: true,
  },
  {
    key: 'whitespace',
    step: '4d',
    group: 'finalize',
    label: '余白ボックス追加',
    description: 'コンテナ内の余白領域を計測して whitespace ノードを追加（実験用）',
    defaultEnabled: false,
  },
  {
    key: 'compress',
    step: '4e',
    group: 'finalize',
    label: '冗長ラッパー圧縮',
    description: '同領域の frame/rect 重複や単一子 cell を属性継承しつつ畳み込み',
    defaultEnabled: true,
  },
  {
    key: 'valueTypes',
    step: '4f',
    group: 'finalize',
    label: '値型付与',
    description: '文字列ノードに date / number / string の型ヒントを付与',
    defaultEnabled: true,
  },
]

export const SIMPLIFY_STEP_GROUPS = [
  { id: 'extract', label: '要素抽出（概略View）' },
  { id: 'snap', label: 'スナップ・量子化（解析連動）' },
  { id: 'display', label: '表示レイヤー' },
]

export const SIMPLIFY_STEPS = [
  {
    key: 'joinAdjacentStrings',
    group: 'extract',
    label: '文字列の隣接結合',
    description: '概略Viewの入力文字列を横方向に隣接結合する',
    defaultEnabled: true,
  },
  {
    key: 'joinAdjacentPaths',
    group: 'extract',
    label: 'パスの隣接結合',
    description: '細線以外のパスを横方向に隣接結合する',
    defaultEnabled: true,
  },
  {
    key: 'classifyThickLines',
    group: 'extract',
    label: '太線分類・統合',
    description: '細長い矩形・パスを罫線（太線）として分類する',
    defaultEnabled: true,
  },
  {
    key: 'hideUnpainted',
    group: 'extract',
    label: '非描画要素を除外',
    description: '塗りも線もない透明な図形を除外する',
    defaultEnabled: true,
  },
  {
    key: 'clusterSnap',
    group: 'snap',
    label: '辺クラスタリング',
    description: '近い座標の辺同士を許容幅内で同じ位置へ揃える',
    defaultEnabled: true,
    affectsLayout: true,
  },
  {
    key: 'anchorPriority',
    group: 'snap',
    label: '線・枠アンカー優先',
    description: '罫線・枠を強い基準として他要素を吸い寄せる（辺クラスタリング ON 時）',
    defaultEnabled: true,
    dependsOn: 'clusterSnap',
    affectsLayout: true,
  },
  {
    key: 'gridQuantize',
    group: 'snap',
    label: 'グリッド丸め',
    description: '座標を gridSize の倍数へ量子化する',
    defaultEnabled: true,
    affectsLayout: true,
  },
  {
    key: 'normalizeStringHeight',
    group: 'snap',
    label: '文字高さ正規化',
    description: '文字列の高さを lineHeight のグリッド丸め値へ揃える',
    defaultEnabled: true,
    affectsLayout: true,
  },
  {
    key: 'collapseLines',
    group: 'snap',
    label: '罫線の線分抽象化',
    description: '罫線の厚み方向を中心軸（0幅）へ畳んで分裂を防ぐ',
    defaultEnabled: true,
    affectsLayout: true,
  },
  {
    key: 'showStrings',
    group: 'display',
    label: '文字列',
    description: '概略Viewに文字列ボックスを表示',
    defaultEnabled: true,
  },
  {
    key: 'showLines',
    group: 'display',
    label: '罫線・太線',
    description: '概略Viewに罫線・太線を表示',
    defaultEnabled: true,
  },
  {
    key: 'showFrames',
    group: 'display',
    label: '枠線・矩形',
    description: '概略Viewに枠線・矩形を表示',
    defaultEnabled: true,
  },
  {
    key: 'showOthers',
    group: 'display',
    label: '画像・その他',
    description: '概略Viewに画像やその他のパスを表示',
    defaultEnabled: true,
  },
  {
    key: 'showGaps',
    group: 'display',
    label: '空白 BB (gap)',
    description: 'ツリーおよび概略Viewに貫通空白（空白行・空白列）を表示',
    defaultEnabled: false,
  },
]

export function createDefaultLayoutPipeline() {
  const result = {}
  for (const step of LAYOUT_STEPS) result[step.key] = step.defaultEnabled
  return result
}

export function normalizeLayoutPipeline(input) {
  const base = createDefaultLayoutPipeline()
  if (!input || typeof input !== 'object') return base
  for (const step of LAYOUT_STEPS) {
    if (typeof input[step.key] === 'boolean') base[step.key] = input[step.key]
  }
  return base
}

export function createDefaultSimplifyOptions() {
  const result = {}
  for (const step of SIMPLIFY_STEPS) result[step.key] = step.defaultEnabled
  return result
}

export function normalizeSimplifyOptions(input) {
  const base = createDefaultSimplifyOptions()
  if (!input || typeof input !== 'object') return base
  for (const step of SIMPLIFY_STEPS) {
    if (typeof input[step.key] === 'boolean') base[step.key] = input[step.key]
  }
  return base
}

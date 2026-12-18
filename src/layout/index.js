import { Box } from './Box.js'
import { joinAdjacent, joinSinglesAcrossWhitespace } from './joinAdjacent.js'
import { measureTargetLimits, measureWhitespace, whitespaceByContainer } from './whitespace.js'
import { addCenteredRows } from './rows.js'
import { groupTextBlocks, mergeTextParagraphs } from './textBlocks.js'
import { groupRepeatingBlocks } from './repeats.js'
import { divideVerticalBoxes } from './verticalBoxes.js'
import { divideHorizontalBoxes } from './horizontalBoxes.js'
import { expandTablesByGeometry } from './tableExpand.js'
import { compressBoxes } from './compressBoxes.js'
import { findFrames, resolveFrameBorders } from './frames.js'
import { classifyThickLines, isSlenderPath, mergeThickLines } from './thickLines.js'
import { quantizePrimitives } from './snap.js'
import { annotateValueTypes } from './valueType.js'
import { normalizeLayoutPipeline } from './pipeline.js'

export { Box } from './Box.js'
export { groupByAnchor, splitRuns, findPeriodicGroups } from './rhythm.js'
export { groupRepeatingBlocks } from './repeats.js'
export {
  LAYOUT_STEPS,
  LAYOUT_STEP_GROUPS,
  SIMPLIFY_STEPS,
  SIMPLIFY_STEP_GROUPS,
  createDefaultLayoutPipeline,
  createDefaultSimplifyOptions,
  normalizeLayoutPipeline,
  normalizeSimplifyOptions,
} from './pipeline.js'

function stripInternalFlags(node) {
  if (!node) return node
  const children = node.children ? node.children.map(stripInternalFlags) : undefined
  if (!('_expandedTable' in node) && !('_crystallized' in node)) {
    return children ? node.with({ children }) : node
  }
  const clone = { ...node }
  delete clone._expandedTable
  delete clone._crystallized
  if (children) clone.children = children
  return new Box(clone)
}

function addWhitespace(container, limits, byContainer, { enableCenteredRows = true } = {}) {
  const members = container.children ?? []
  const whitespace = byContainer.get(container) ?? []
  if (!members.length && !whitespace.length) return container

  const children = members.map(box =>
    box.isWhitespaceContainer ? addWhitespace(box, limits, byContainer, { enableCenteredRows }) : box)
  const combined = [...children, ...whitespace]
  const nextChildren = enableCenteredRows ? addCenteredRows(combined, limits) : combined
  return container.with({ children: nextChildren.sort(Box.readingOrder) })
}

/**
 * PDF から抽出した文字列・図形プリミティブ群を、階層構造（ページ → VBox/HBox/Table/枠線/テキスト）へ組み立てる。
 * pipeline オプションで各切り分けステップを個別に ON/OFF できる。
 */
export function buildLayout(
  rawStrings,
  rawGraphics,
  { width, height },
  pageNumber,
  { gridSize = 0, pipeline, snapOptions } = {},
) {
  const steps = normalizeLayoutPipeline(pipeline)
  const strings = rawStrings.map(Box.fromTree)
  const graphics = rawGraphics.map(Box.fromTree)

  // 1a. 生座標で近接するパス・文字列を横方向に結合（PDF 内部都合で千切れた文字片の復元）
  let rawShapes
  let adjacentStrings
  if (steps.joinAdjacent) {
    const paths = graphics.filter(box => box.kind === 'path')
    const slenderPaths = paths.filter(isSlenderPath)
    const otherPaths = paths.filter(box => !isSlenderPath(box))
    rawShapes = [...joinAdjacent(otherPaths), ...slenderPaths, ...graphics.filter(box => box.kind !== 'path')]
    adjacentStrings = joinAdjacent(strings)
  } else {
    rawShapes = graphics
    adjacentStrings = strings
  }

  const page = new Box({
    id: 'page',
    kind: 'page',
    label: pageNumber + 'ページ',
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    children: [...adjacentStrings, ...rawShapes],
  })

  // 1b. 均等割付など 1 文字ずつ離れた同一フォント文字列を結合
  let restoredStrings = adjacentStrings
  if (steps.joinSingles) {
    const joinedStrings = joinSinglesAcrossWhitespace(adjacentStrings, page)
    restoredStrings = joinedStrings.length < adjacentStrings.length
      ? (steps.joinAdjacent ? joinAdjacent(joinedStrings) : joinedStrings)
      : adjacentStrings
  }

  // 1c. 生座標で細長い矩形・パスを「太線」として分類・統合（セル単位で断片化した罫線を先に連続線へ復元）
  let labeledShapes = steps.thickLines
    ? classifyThickLines([...restoredStrings, ...rawShapes])
    : [...restoredStrings, ...rawShapes]
  let horizontalStrings = labeledShapes.filter(box => box.kind === 'string')

  // 1d. 抽象化（スナップ＋グリッド量子化）を適用し、太線を再統合・垂直罫線を跨がない範囲で文字列を再結合する
  if (steps.quantize && gridSize > 0) {
    const nonStringShapes = labeledShapes.filter(box => box.kind !== 'string')
    const quantized = quantizePrimitives(horizontalStrings, nonStringShapes, { gridSize, snapOptions })
    const quantizedShapes = steps.thickLines ? mergeThickLines(quantized.graphics) : quantized.graphics
    const verticalLines = quantizedShapes.filter(box => box.isBorderLine && !box.isHorizontal)
    const quantizedRects = quantizedShapes.filter(box => box.kind === 'rect' && !box.isThickLine)
    horizontalStrings = steps.joinAdjacent
      ? joinAdjacent(quantized.strings, verticalLines, quantizedRects)
      : quantized.strings
    labeledShapes = [...horizontalStrings, ...quantizedShapes]
  }

  const horizontalLines = labeledShapes.filter(box => box.isBorderLine && box.isHorizontal)
  const rectContainers = labeledShapes.filter(box => box.kind === 'rect' && !box.isThickLine)

  // 2a. 揃え軸（左/右/中央）に沿った縦の連続文字列をテキストブロック化
  const textBlocks = steps.textBlocks
    ? groupTextBlocks(horizontalStrings, horizontalLines, rectContainers)
    : horizontalStrings
  const labeled = [...textBlocks, ...labeledShapes.filter(box => box.kind !== 'string')]

  // 2b-2c. 太線・罫線・矩形から枠線（frame）を構築・正規化
  let resolved = labeled
  if (steps.frames) {
    const frames = findFrames(labeled)
    resolved = steps.resolveFrameBorders
      ? resolveFrameBorders([...labeled, ...frames])
      : [...labeled, ...frames]
  }

  // 3a-3h. 包含ツリー構築 → 縦分割（VBox）→ 横分割（HBox / Table）→ Table 幾何拡張 & 結晶化 2 パス
  const divideOptions = {
    enableHBox: steps.horizontalBoxes,
    enableTable: steps.tables,
    enableVBox: steps.verticalBoxes,
    stagedHBox: steps.stagedHBox,
    emitGaps: steps.gapBoxes,
  }
  const vertical = divideVerticalBoxes(page.with({ children: resolved }), {
    enableContainment: steps.containment,
    enableVBox: steps.verticalBoxes,
    emitGaps: steps.gapBoxes,
  })
  let divided = divideHorizontalBoxes(vertical, divideOptions)

  if (steps.expandTables && steps.tables) {
    const { expandedTables, consumedIds } = expandTablesByGeometry(divided, resolved)
    if (expandedTables.length > 0 && steps.tableCrystallize) {
      const crystallizedTables = expandedTables.map(table => table.with({ _crystallized: true }))
      const remaining = resolved.filter(box => !consumedIds.has(box.id))
      const pass2Vertical = divideVerticalBoxes(page.with({ children: [...remaining, ...crystallizedTables] }), {
        enableContainment: steps.containment,
        enableVBox: steps.verticalBoxes,
        emitGaps: steps.gapBoxes,
      })
      divided = divideHorizontalBoxes(pass2Vertical, divideOptions)
    }
  }

  // 4a. 空白行 BB（gap）と確定コンテナ内壁を使った後段の段落（text）統合
  const withParagraphs = steps.mergeParagraphs ? mergeTextParagraphs(divided) : divided

  // 4b. 確定 VBox 内の gap リズム・周期性（3回以上）から repeat > group を抽出
  const withRepeats = steps.repeatGroups ? groupRepeatingBlocks(withParagraphs) : withParagraphs

  // 4c-4d. 中央ぞろえ行の検出・余白ボックス追加
  let postDivided = withRepeats
  if (steps.whitespace || steps.centeredRows) {
    let limits
    let byContainer
    if (steps.whitespace) {
      const whitespace = measureWhitespace(withRepeats)
      limits = whitespace.limits
      byContainer = whitespaceByContainer(whitespace)
    } else {
      limits = measureTargetLimits(withRepeats, box => box.kind === 'string' && box.left < box.right && box.top < box.bottom)
      byContainer = new Map()
    }
    postDivided = addWhitespace(withRepeats, limits, byContainer, {
      enableCenteredRows: steps.centeredRows,
    })
  }

  // 4c-4d. 冗長ラッパーの圧縮 → 文字列の値型（日付/数値/文字列）を付与
  const compressed = steps.compress ? compressBoxes(postDivided, { unwrapCells: true }) : postDivided
  const typed = steps.valueTypes ? annotateValueTypes(compressed) : compressed
  return stripInternalFlags(typed)
}

/** レイアウト木から Table（外形＋内部構成）・Repeat・HBox・枠線数の構造要約を作る */
export function summarizeLayoutStructure(root) {
  const tables = []
  const tableDetails = []
  const repeats = []
  const repeatDetails = []
  let frames = 0
  let totalHbox = 0
  let tableInnerHbox = 0
  let tableInnerText = 0
  let tableInnerStrings = 0

  function countInside(node) {
    let hb = 0
    let tx = 0
    let str = 0
    function scan(cur) {
      if (!cur) return
      if (cur.kind === 'hbox') hb++
      else if (cur.kind === 'text') tx++
      else if (cur.kind === 'string') str++
      for (const c of cur.children ?? []) scan(c)
    }
    scan(node)
    return { hb, tx, str }
  }

  function walk(node) {
    if (!node) return
    if (node.kind === 'hbox') totalHbox++
    if (node.kind === 'table') {
      const trs = (node.children ?? []).filter(c => c.kind === 'tr')
      let maxCols = 0
      let tdTotal = 0
      for (const tr of trs) {
        const cols = (tr.children ?? []).filter(c => c.kind === 'td').length
        if (cols > maxCols) maxCols = cols
        tdTotal += cols
      }
      const inner = countInside(node)
      tableInnerHbox += inner.hb
      tableInnerText += inner.tx
      tableInnerStrings += inner.str
      tables.push(`${trs.length}×${maxCols}`)
      tableDetails.push(`${trs.length}×${maxCols}:${tdTotal}:${inner.hb}:${inner.tx}:${inner.str}`)
    } else if (node.kind === 'repeat') {
      const groups = (node.children ?? []).filter(c => c.kind === 'group')
      const groupSizes = groups.map(g => (g.children ?? []).filter(c => !c.isUnpainted).length).join('.')
      repeats.push(groups.length)
      repeatDetails.push(`${groups.length}:${groupSizes}`)
    }
    if (node.kind === 'frame' || node.border) frames++
    for (const child of node.children ?? []) walk(child)
  }
  walk(root)

  const parts = []
  if (tables.length) {
    const detail = tables.length <= 3 ? `(${tables.join(',')})` : ''
    parts.push(`表${tables.length}${detail}`)
  }
  if (repeats.length) parts.push(`反復${repeats.join(',')}`)
  if (!parts.length) parts.push(frames ? `枠${frames}` : '表0')

  const hasStructured = tables.length > 0 || repeats.length > 0
  return {
    tables,
    tableDetails,
    repeats,
    frames,
    totalHbox,
    tableInnerHbox,
    tableInnerText,
    tableInnerStrings,
    signature: hasStructured
      ? `T:${tableDetails.join(',')}|R:${repeatDetails.join(',')}|H:${totalHbox}`
      : `F:${frames}|H:${totalHbox}`,
    summary: parts.join(' '),
  }
}

/**
 * 複数の gridSize 候補で buildLayout を試し、表の数・内部構成・Repeat・HBox が
 * 変化する境界のバリエーションだけを重複排除して返す。
 * 同一構成になる gridSize 群では、最小の変化（最小の gridSize）を代表値として採用する。
 */
export function collectGridVariants(
  rawStrings,
  rawGraphics,
  viewport,
  pageNumber,
  { gridSteps = [0, 1, 2, 3, 5], pipeline, snapOptions } = {},
) {
  const orderedSteps = [...gridSteps].sort((a, b) => a - b)
  const bySig = new Map()
  const variants = []
  for (const gridSize of orderedSteps) {
    const built = buildLayout(rawStrings, rawGraphics, viewport, pageNumber, {
      gridSize,
      pipeline,
      snapOptions,
    })
    const info = summarizeLayoutStructure(built)
    const existing = bySig.get(info.signature)
    if (existing) {
      existing.gridSizes.push(gridSize)
    } else {
      const entry = {
        gridSize,
        gridSizes: [gridSize],
        ...info,
      }
      bySig.set(info.signature, entry)
      variants.push(entry)
    }
  }

  // 同じ summary 表示が複数候補にあるときだけ、内部構成の差分（HBox/段落/文字数）を短い補足として添える
  const summaryCounts = new Map()
  for (const v of variants) summaryCounts.set(v.summary, (summaryCounts.get(v.summary) ?? 0) + 1)
  for (const v of variants) {
    if ((summaryCounts.get(v.summary) ?? 0) <= 1) {
      v.detailTag = ''
      continue
    }
    const peers = variants.filter(p => p.summary === v.summary)
    const tags = []
    if (new Set(peers.map(p => p.totalHbox)).size > 1) tags.push(`H${v.totalHbox}`)
    if (new Set(peers.map(p => p.tableInnerText)).size > 1) tags.push(`段${v.tableInnerText}`)
    if (new Set(peers.map(p => p.tableInnerStrings)).size > 1) tags.push(`文${v.tableInnerStrings}`)
    if (!tags.length && new Set(peers.map(p => p.tableInnerHbox)).size > 1) tags.push(`内H${v.tableInnerHbox}`)
    v.detailTag = tags.join(' ')
  }

  return variants
}

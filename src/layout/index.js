import { Box } from './Box.js'
import { joinAdjacent, joinSinglesAcrossWhitespace } from './joinAdjacent.js'
import { measureTargetLimits, measureWhitespace, whitespaceByContainer } from './whitespace.js'
import { addCenteredRows } from './rows.js'
import { groupTextBlocks } from './textBlocks.js'
import { divideVerticalBoxes } from './verticalBoxes.js'
import { divideHorizontalBoxes } from './horizontalBoxes.js'
import { compressBoxes } from './compressBoxes.js'
import { findFrames, resolveFrameBorders } from './frames.js'
import { classifyThickLines, isSlenderPath, mergeThickLines } from './thickLines.js'
import { quantizePrimitives } from './snap.js'
import { annotateValueTypes } from './valueType.js'

export { Box } from './Box.js'

const enableWhitespace = false

function addWhitespace(container, limits, byContainer) {
  const members = container.children ?? []
  const whitespace = byContainer.get(container) ?? []
  if (!members.length && !whitespace.length) return container

  const children = members.map(box => box.isWhitespaceContainer ? addWhitespace(box, limits, byContainer) : box)
  return container.with({ children: addCenteredRows([...children, ...whitespace], limits).sort(Box.readingOrder) })
}

/**
 * PDF から抽出した文字列・図形プリミティブ群を、階層構造（ページ → VBox/HBox/Table/枠線/テキスト）へ組み立てる。
 */
export function buildLayout(rawStrings, rawGraphics, { width, height }, pageNumber, { gridSize = 0 } = {}) {
  const strings = rawStrings.map(Box.fromTree)
  const graphics = rawGraphics.map(Box.fromTree)

  // 1. 生座標で近接するパス・文字列を横方向に結合（PDF 内部都合で千切れた文字片の復元）
  const paths = graphics.filter(box => box.kind === 'path')
  const slenderPaths = paths.filter(isSlenderPath)
  const otherPaths = paths.filter(box => !isSlenderPath(box))
  const rawShapes = [...joinAdjacent(otherPaths), ...slenderPaths, ...graphics.filter(box => box.kind !== 'path')]
  const adjacentStrings = joinAdjacent(strings)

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

  // 2. 均等割付など 1 文字ずつ離れた同一フォント文字列を結合
  const joinedStrings = joinSinglesAcrossWhitespace(adjacentStrings, page)
  const restoredStrings = joinedStrings.length < adjacentStrings.length ? joinAdjacent(joinedStrings) : adjacentStrings

  // 3. 生座標で細長い矩形・パスを「太線」として分類・統合（セル単位で断片化した罫線を先に連続線へ復元）
  let labeledShapes = classifyThickLines([...restoredStrings, ...rawShapes])
  let horizontalStrings = labeledShapes.filter(box => box.kind === 'string')

  // 3.5. 抽象化（スナップ＋グリッド量子化）を適用し、太線を再統合・垂直罫線を跨がない範囲で文字列を再結合する
  if (gridSize > 0) {
    const nonStringShapes = labeledShapes.filter(box => box.kind !== 'string')
    const quantized = quantizePrimitives(horizontalStrings, nonStringShapes, { gridSize })
    const quantizedShapes = mergeThickLines(quantized.graphics)
    const verticalLines = quantizedShapes.filter(box => box.isBorderLine && !box.isHorizontal)
    const quantizedRects = quantizedShapes.filter(box => box.kind === 'rect' && !box.isThickLine)
    horizontalStrings = joinAdjacent(quantized.strings, verticalLines, quantizedRects)
    labeledShapes = [...horizontalStrings, ...quantizedShapes]
  }

  const horizontalLines = labeledShapes.filter(box => box.isBorderLine && box.isHorizontal)
  const rectContainers = labeledShapes.filter(box => box.kind === 'rect' && !box.isThickLine)

  // 4. 揃え軸（左/右/中央）に沿った縦の連続文字列をテキストブロック化
  const textBlocks = groupTextBlocks(horizontalStrings, horizontalLines, rectContainers)
  const labeled = [...textBlocks, ...labeledShapes.filter(box => box.kind !== 'string')]

  // 5. 太線・罫線・矩形から枠線（frame）を構築・正規化
  const frames = findFrames(labeled)
  const resolved = resolveFrameBorders([...labeled, ...frames])

  // 6. 包含ツリー構築 → 縦分割（VBox）→ 横分割（HBox / Table）を再帰適用
  const divided = divideHorizontalBoxes(divideVerticalBoxes(page.with({ children: resolved })))

  // 7. 中央ぞろえ行の検出 → 冗長ラッパーの圧縮 → 文字列の値型（日付/数値/文字列）を付与
  let limits
  let byContainer
  if (enableWhitespace) {
    const whitespace = measureWhitespace(divided)
    limits = whitespace.limits
    byContainer = whitespaceByContainer(whitespace)
  } else {
    limits = measureTargetLimits(divided, box => box.kind === 'string' && box.left < box.right && box.top < box.bottom)
    byContainer = new Map()
  }
  const withWhitespace = addWhitespace(divided, limits, byContainer)
  return annotateValueTypes(compressBoxes(withWhitespace, { unwrapCells: true }))
}

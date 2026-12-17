import { Box } from './Box.js'
import { joinAdjacent } from './joinAdjacent.js'
import { classifyThickLines, isSlenderPath } from './thickLines.js'

/**
 * 簡略 View（豆腐＝文字列・線・箱・画像）用の入力要素を抽出する。
 * 既存のレイアウト構造には手を加えず、観察用のフラットな要素リストを返す。
 */
export function extractSimplifiedBoxes(rawStrings, rawGraphics, options = {}) {
  const {
    joinAdjacentStrings = true,
    joinAdjacentPaths = true,
    classifyThickLines: enableThickLines = true,
    hideUnpainted = true,
  } = options

  const rawStringBoxes = rawStrings.map(Box.fromTree)
  const strings = joinAdjacentStrings ? joinAdjacent(rawStringBoxes) : rawStringBoxes
  const graphics = rawGraphics.map(Box.fromTree)

  const paths = graphics.filter(box => box.kind === 'path')
  const slenderPaths = paths.filter(isSlenderPath)
  const otherPaths = paths.filter(box => !isSlenderPath(box))
  const shapes = [
    ...(joinAdjacentPaths ? joinAdjacent(otherPaths) : otherPaths),
    ...slenderPaths,
    ...graphics.filter(box => box.kind !== 'path'),
  ]

  const combined = [...strings, ...shapes]
  const classified = enableThickLines ? classifyThickLines(combined) : combined
  return hideUnpainted ? classified.filter(box => !box.isUnpainted) : classified
}

function isLineLike(box) {
  if (box.isBorderLine || box.kind === 'rule' || isSlenderPath(box)) return true
  if (box.kind === 'rect') {
    const short = Math.min(box.width, box.height)
    const long = Math.max(box.width, box.height)
    return short <= 4 && long >= Math.max(short * 3, 6)
  }
  return false
}

function isAnchorBox(box) {
  return isLineLike(box) || box.kind === 'frame'
}

function quantize(value, gridSize) {
  return gridSize > 0 ? Math.round(value / gridSize) * gridSize : value
}

/** 罫線の厚み方向は中心座標に統一し、両辺が別グリッドへ分裂するのを防ぐ */
function edgeCoordinate(box, side, gridSize, collapseLines = true) {
  if (collapseLines && isLineLike(box) && gridSize > 0) {
    if (box.width >= box.height && (side === 'top' || side === 'bottom')) return box.centerY
    if (box.height > box.width && (side === 'left' || side === 'right')) return box.centerX
  }
  return box[side]
}

/**
 * 1 軸上の同じ向きの辺（例: 全要素の left）をクラスタリングし、
 * クラスタ代表値をグリッドサイズに丸めたスナップ先マップを返す。
 * 先にスナップしてからグリッドに落とすことで、境界またぎによる引き裂きを防ぐ。
 */
function clusterEdgeCoordinates(entries, tolerance, gridSize) {
  if (!entries.length || (tolerance <= 0 && gridSize <= 0)) {
    return { snappedByIndex: new Map(), guides: [] }
  }

  // 線・枠などの強いアンカーを優先して処理し、同種なら座標昇順にする
  const sorted = entries.toSorted((a, b) =>
    Number(b.isAnchor) - Number(a.isAnchor) || a.value - b.value
  )

  const clusters = []
  for (const entry of sorted) {
    const targetCluster = clusters.find(c =>
      Math.abs(entry.value - c.anchor) <= tolerance &&
      (c.hasAnchor || !entry.isAnchor)
    )
    if (targetCluster) {
      targetCluster.items.push(entry)
      targetCluster.hasAnchor ||= entry.isAnchor
    } else {
      const nearby = clusters.find(c => Math.abs(entry.value - c.anchor) <= tolerance)
      if (nearby) {
        nearby.items.push(entry)
      } else {
        clusters.push({
          anchor: entry.value,
          hasAnchor: entry.isAnchor,
          items: [entry],
        })
      }
    }
  }

  const snappedByIndex = new Map()
  const guides = []
  for (const cluster of clusters) {
    // アンカー（線・枠）が含まれる場合は最初のアンカー値を採用し、なければ平均値に揃える
    const rawTarget = cluster.hasAnchor
      ? cluster.items.find(item => item.isAnchor).value
      : cluster.items.reduce((sum, item) => sum + item.value, 0) / cluster.items.length
    const targetValue = quantize(rawTarget, gridSize)

    let anyMoved = false
    for (const item of cluster.items) {
      snappedByIndex.set(item.index, targetValue)
      if (Math.abs(targetValue - item.value) > 1e-6) anyMoved = true
    }
    if (anyMoved || cluster.items.length > 1) {
      guides.push({ value: targetValue, count: cluster.items.length, anchored: cluster.hasAnchor })
    }
  }

  return { snappedByIndex, guides }
}

function collectFontSizes(boxes) {
  const sizes = new Set()
  for (const box of boxes) {
    if (box.kind === 'string') {
      sizes.add(Math.round((box.lineHeight ?? box.height) * 10) / 10)
    }
  }
  return [...sizes].sort((a, b) => a - b)
}

/**
 * 指定されたグリッドサイズ（pt）でスナップ＋グリッド量子化を行う。
 * - gridSize = 0 のときは無加工で返す
 * - 文字列は top をスナップ＋グリッドに揃え、高さは lineHeight（フォントサイズ）をグリッドに丸めて算出する
 * - 罫線は位置をグリッドに揃え、細線でも消えないよう最小厚みを保護する
 */
export function snapCoordinates(boxes, {
  gridSize = 1,
  tolerance = gridSize,
  clusterSnap = true,
  anchorPriority = true,
  gridQuantize = true,
  normalizeStringHeight = true,
  collapseLines = true,
} = {}) {
  const effectiveGrid = gridQuantize ? gridSize : 0
  const effectiveTolerance = clusterSnap ? tolerance : 0
  if (!boxes.length || (gridSize <= 0 && tolerance <= 0) || (!clusterSnap && !gridQuantize)) {
    return {
      boxes,
      guides: { x: [], y: [] },
      stats: { movedBoxes: 0, maxDelta: 0, fontSizes: collectFontSizes(boxes) },
    }
  }

  const makeEntries = (side) => boxes.map((box, index) => ({
    index,
    value: edgeCoordinate(box, side, gridSize, collapseLines),
    isAnchor: anchorPriority && isAnchorBox(box),
  }))

  const emptySnap = { snappedByIndex: new Map(), guides: [] }
  const leftSnap = clusterSnap ? clusterEdgeCoordinates(makeEntries('left'), effectiveTolerance, effectiveGrid) : emptySnap
  const rightSnap = clusterSnap ? clusterEdgeCoordinates(makeEntries('right'), effectiveTolerance, effectiveGrid) : emptySnap
  const topSnap = clusterSnap ? clusterEdgeCoordinates(makeEntries('top'), effectiveTolerance, effectiveGrid) : emptySnap
  const bottomSnap = clusterSnap ? clusterEdgeCoordinates(makeEntries('bottom'), effectiveTolerance, effectiveGrid) : emptySnap

  let movedBoxes = 0
  let maxDelta = 0
  const fontSizeSet = new Set()

  const snappedBoxes = boxes.map((box, index) => {
    let left = leftSnap.snappedByIndex.get(index) ?? quantize(edgeCoordinate(box, 'left', gridSize, collapseLines), effectiveGrid)
    let right = rightSnap.snappedByIndex.get(index) ?? quantize(edgeCoordinate(box, 'right', gridSize, collapseLines), effectiveGrid)
    let top = topSnap.snappedByIndex.get(index) ?? quantize(edgeCoordinate(box, 'top', gridSize, collapseLines), effectiveGrid)
    let bottom = bottomSnap.snappedByIndex.get(index) ?? quantize(edgeCoordinate(box, 'bottom', gridSize, collapseLines), effectiveGrid)
    let nextLineHeight = box.lineHeight

    if (box.kind === 'string') {
      if (normalizeStringHeight) {
        // 文字の高さはフォントサイズ（lineHeight）からグリッド単位で決定し、上下ブレをなくす
        const rawFontSize = box.lineHeight || box.height
        const snappedFontSize = effectiveGrid > 0
          ? Math.max(effectiveGrid, quantize(rawFontSize, effectiveGrid))
          : rawFontSize
        bottom = top + snappedFontSize
        nextLineHeight = snappedFontSize
        fontSizeSet.add(Math.round(snappedFontSize * 10) / 10)
      } else {
        fontSizeSet.add(Math.round((box.lineHeight ?? box.height) * 10) / 10)
      }

      if (right - left < Math.min(box.width, effectiveGrid || 0.5)) {
        right = left + Math.max(effectiveGrid || 0.5, quantize(box.width, effectiveGrid))
      }
    } else if (isLineLike(box) && collapseLines) {
      if (box.width >= box.height) {
        // 水平線：中心軸の Y 座標をグリッド線上に乗せ、0 幅（線分）として抽象化
        bottom = top
        if (right - left < Math.min(box.width, 0.5)) {
          left = quantize(box.left, effectiveGrid)
          right = left + Math.max(effectiveGrid || 0.5, quantize(box.width, effectiveGrid))
        }
      } else {
        // 垂直線：中心軸の X 座標をグリッド線上に乗せ、0 幅（線分）として抽象化
        right = left
        if (bottom - top < Math.min(box.height, 0.5)) {
          top = quantize(box.top, effectiveGrid)
          bottom = top + Math.max(effectiveGrid || 0.5, quantize(box.height, effectiveGrid))
        }
      }
    } else {
      // 箱・枠・画像など：潰れ防止
      const minW = Math.min(box.width, effectiveGrid || 0.5)
      const minH = Math.min(box.height, effectiveGrid || 0.5)
      if (right - left < minW) {
        right = left + Math.max(minW, quantize(box.width, effectiveGrid))
      }
      if (bottom - top < minH) {
        bottom = top + Math.max(minH, quantize(box.height, effectiveGrid))
      }
    }

    const delta = Math.max(
      Math.abs(left - box.left),
      Math.abs(right - box.right),
      Math.abs(top - box.top),
      Math.abs(bottom - box.bottom)
    )
    if (delta > 0.01) {
      movedBoxes++
      if (delta > maxDelta) maxDelta = delta
    }

    return box.with({
      left,
      top,
      right,
      bottom,
      ...(nextLineHeight !== undefined ? { lineHeight: nextLineHeight } : {}),
    })
  })

  return {
    boxes: snappedBoxes,
    guides: {
      x: [...leftSnap.guides, ...rightSnap.guides],
      y: [...topSnap.guides, ...bottomSnap.guides],
    },
    stats: {
      movedBoxes,
      maxDelta,
      fontSizes: [...fontSizeSet].sort((a, b) => a - b),
    },
  }
}

/**
 * PDF から抽出した生プリミティブ（文字列・図形）に対し、レイアウト解析の最上流で
 * スナップ＋グリッド量子化を適用する。gridSize <= 0 のときはそのまま Box 化して返す。
 */
export function quantizePrimitives(rawStrings, rawGraphics, { gridSize = 0, snapOptions = {} } = {}) {
  const strings = rawStrings.map(Box.fromTree)
  const graphics = rawGraphics.map(Box.fromTree)
  if (gridSize <= 0) return { strings, graphics }

  const paintedGraphics = graphics.filter(box => !box.isUnpainted)
  const unpaintedGraphics = graphics.filter(box => box.isUnpainted)
  const { boxes } = snapCoordinates([...strings, ...paintedGraphics], { ...snapOptions, gridSize })

  return {
    strings: boxes.slice(0, strings.length),
    graphics: [...boxes.slice(strings.length), ...unpaintedGraphics],
  }
}

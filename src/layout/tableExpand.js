import { Box } from './Box.js'
import { PT } from './tolerances.js'

function collectIds(node, ids) {
  if (node?.id) ids.add(node.id)
  for (const child of node?.children ?? []) collectIds(child, ids)
}

function collectSeedTables(node, out = []) {
  if (!node) return out
  if (node.kind === 'table') {
    const trs = (node.children ?? []).filter(c => c.kind === 'tr')
    const maxCols = Math.max(0, ...trs.map(tr => (tr.children ?? []).filter(c => c.kind === 'td').length))
    if (trs.length >= 3 && maxCols >= 2) {
      out.push(node)
      return out
    }
  }
  for (const child of node.children ?? []) collectSeedTables(child, out)
  return out
}

function measureTableMetrics(table) {
  const trs = (table.children ?? []).filter(c => c.kind === 'tr')
  const innerGaps = []
  const colWidths = []
  for (const tr of trs) {
    const tds = (tr.children ?? []).filter(c => c.kind === 'td').toSorted(Box.byLeft)
    for (let i = 0; i < tds.length; i++) {
      colWidths.push(tds[i].width)
      if (i > 0) {
        const prevOcc = tds[i - 1].occupiedChildren()
        const nextOcc = tds[i].occupiedChildren()
        if (prevOcc.length && nextOcc.length) {
          const prevRight = Math.max(...prevOcc.map(c => c.right))
          const nextLeft = Math.min(...nextOcc.map(c => c.left))
          if (nextLeft > prevRight) innerGaps.push(nextLeft - prevRight)
        }
      }
    }
  }
  const maxInnerGap = innerGaps.length ? Math.max(...innerGaps) : 10
  const avgColWidth = colWidths.length
    ? colWidths.reduce((s, w) => s + w, 0) / colWidths.length
    : 40
  return { trs, maxInnerGap, avgColWidth }
}

/** 指定方向の隣接候補から、最もテーブルに近い 1 列分の X 帯を抽出する */
function findAdjacentColumnBand(candidates, edgeX, side, maxGap, maxColWidth) {
  const sideItems = candidates.filter(box =>
    side === 'left'
      ? box.right <= edgeX + PT.ALIGN && edgeX - box.right <= maxGap
      : box.left >= edgeX - PT.ALIGN && box.left - edgeX <= maxGap,
  )
  if (!sideItems.length) return null

  // 水平方向に重なり合う候補を X 区間へマージし、テーブルに最も近い区間を選ぶ
  const sorted = sideItems.toSorted((a, b) => a.left - b.left || a.right - b.right)
  const intervals = []
  for (const box of sorted) {
    const last = intervals.at(-1)
    if (last && box.left <= last.right + PT.CONTACT) {
      last.right = Math.max(last.right, box.right)
    } else {
      intervals.push({ left: box.left, right: box.right })
    }
  }

  const chosen = side === 'left' ? intervals.at(-1) : intervals[0]
  if (!chosen) return null
  const colWidth = chosen.right - chosen.left
  if (colWidth <= 0 || colWidth > maxColWidth) return null
  return chosen
}

function crossesFrameBoundary(frames, table, colBand, side) {
  const gapLeft = side === 'left' ? colBand.right : table.right
  const gapRight = side === 'left' ? table.left : colBand.left
  for (const f of frames) {
    if (f.bottom < table.top + PT.ALIGN || f.top > table.bottom - PT.ALIGN) continue
    // テーブルと隣接列の隙間を縦に横切る frame 辺があるか
    const leftEdgeBetween = f.left >= gapLeft - PT.ALIGN && f.left <= gapRight + PT.ALIGN
    const rightEdgeBetween = f.right >= gapLeft - PT.ALIGN && f.right <= gapRight + PT.ALIGN
    if (leftEdgeBetween || rightEdgeBetween) return true
  }
  return false
}

function tryExpandOneColumn(table, resolved, consumedIds, frames, side, maxInnerGap, avgColWidth) {
  const trs = (table.children ?? []).filter(c => c.kind === 'tr')
  const maxGap = Math.max(maxInnerGap * 2.5, 16)
  const maxColWidth = Math.max(avgColWidth * 3, 80)

  // テーブルの Y 範囲に完全に収まる未使用の描画要素だけを候補にする（包含ガード）
  const candidates = resolved.filter(box =>
    !consumedIds.has(box.id) &&
    !box.isUnpainted &&
    !box.isBorderLine &&
    box.kind !== 'frame' &&
    box.top >= table.top - PT.ALIGN &&
    box.bottom <= table.bottom + PT.ALIGN,
  )
  if (candidates.length < 3) return null

  const edgeX = side === 'left' ? table.left : table.right
  const colBand = findAdjacentColumnBand(candidates, edgeX, side, maxGap, maxColWidth)
  if (!colBand) return null
  if (crossesFrameBoundary(frames, table, colBand, side)) return null

  // X 帯に重なる候補を集め、X 帯から大きくはみ出す要素が混ざっていれば安全のため中止
  const bandItems = candidates.filter(box =>
    box.right > colBand.left - PT.ALIGN && box.left < colBand.right + PT.ALIGN,
  )
  if (bandItems.some(box => box.left < colBand.left - PT.ALIGN || box.right > colBand.right + PT.ALIGN)) {
    return null
  }

  // 各行 tr[k] の Y 帯へ要素を割り当てる（行を跨ぐ要素があれば中止）
  const byRow = trs.map(() => [])
  for (const box of bandItems) {
    const matchingRows = []
    for (let r = 0; r < trs.length; r++) {
      const tr = trs[r]
      const overlap = Math.min(box.bottom, tr.bottom) - Math.max(box.top, tr.top)
      if (overlap > PT.CONTACT) matchingRows.push(r)
    }
    if (matchingRows.length !== 1) return null
    const rowIdx = matchingRows[0]
    const tr = trs[rowIdx]
    if (box.top < tr.top - PT.ALIGN || box.bottom > tr.bottom + PT.ALIGN) return null
    byRow[rowIdx].push(box)
  }

  // 80% 以上の行（かつ最低 3 行）に 1 対 1 で対応する要素が存在すること
  const filledRows = byRow.filter(list => list.length > 0).length
  if (filledRows < Math.max(3, Math.ceil(trs.length * 0.8))) return null

  const newLeft = Math.min(table.left, colBand.left)
  const newRight = Math.max(table.right, colBand.right)
  const nextTrs = trs.map((tr, rIdx) => {
    const rowNum = rIdx + 1
    const existingTds = (tr.children ?? []).filter(c => c.kind === 'td').toSorted(Box.byLeft)
    const extras = (tr.children ?? []).filter(c => c.kind !== 'td')
    const newTd = new Box({
      id: tr.id + '/td/new',
      kind: 'td',
      label: 'td',
      left: colBand.left,
      top: tr.top,
      right: colBand.right,
      bottom: tr.bottom,
      children: byRow[rIdx].toSorted(Box.readingOrder),
    })
    const orderedTds = side === 'left' ? [newTd, ...existingTds] : [...existingTds, newTd]
    const renumberedTds = orderedTds.map((td, colIdx) =>
      td.with({
        id: tr.id + '/td/' + (colIdx + 1),
        kind: 'td',
        label: 'td#' + rowNum + '-' + (colIdx + 1),
      }),
    )
    return tr.with({
      left: newLeft,
      right: newRight,
      children: [...renumberedTds, ...extras].sort(Box.readingOrder),
    })
  })

  for (const box of bandItems) consumedIds.add(box.id)
  return table.with({
    left: newLeft,
    right: newRight,
    _expandedTable: true,
    children: nextTrs,
  })
}

/**
 * 絶対座標・ベースライン（tr の Y 帯）基準で、既存 Table の左右に隣接する欠け列を安全に吸着する。
 * 拡張が発生した Table リストと、吸着済みプリミティブ ID 集合を返す。
 */
export function expandTablesByGeometry(divided, resolved) {
  const seeds = collectSeedTables(divided)
  if (!seeds.length) return { expandedTables: [], consumedIds: new Set() }

  // 大きい Table（セル数が多い順）から優先して吸着する
  const orderedSeeds = seeds
    .map(seed => {
      const trs = (seed.children ?? []).filter(c => c.kind === 'tr')
      const maxCols = Math.max(0, ...trs.map(tr => (tr.children ?? []).filter(c => c.kind === 'td').length))
      return { seed, score: trs.length * maxCols }
    })
    .sort((a, b) => b.score - a.score)
    .map(entry => entry.seed)

  const frames = resolved.filter(box => box.kind === 'frame')
  const consumedIds = new Set()
  const expandedTables = []

  for (const seed of orderedSeeds) {
    const seedIds = new Set()
    collectIds(seed, seedIds)
    // すでに大きい Table に吸着されたシードはスキップ
    let alreadyTaken = false
    for (const id of seedIds) {
      if (consumedIds.has(id)) {
        alreadyTaken = true
        break
      }
    }
    if (alreadyTaken) continue

    const localConsumed = new Set([...consumedIds, ...seedIds])
    const { maxInnerGap, avgColWidth } = measureTableMetrics(seed)
    let current = seed
    let expanded = false

    for (const side of ['left', 'right']) {
      for (let step = 0; step < 3; step++) {
        const next = tryExpandOneColumn(current, resolved, localConsumed, frames, side, maxInnerGap, avgColWidth)
        if (!next) break
        current = next
        expanded = true
      }
    }

    if (expanded) {
      for (const id of localConsumed) consumedIds.add(id)
      expandedTables.push(current)
    }
  }

  return { expandedTables, consumedIds }
}

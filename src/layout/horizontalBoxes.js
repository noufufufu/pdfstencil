import { Box, ENTITY_KINDS } from './Box.js'
import { near } from './axis.js'
import { PT } from './tolerances.js'
import { compressBoxes } from './compressBoxes.js'
import { divideNodeVertically } from './verticalBoxes.js'
import { median } from './rhythm.js'

function hasEntity(box) {
  if (ENTITY_KINDS.has(box.kind) || box.kind === 'frame' || box.kind === 'table') return true
  if (box.kind === 'rect' && !box.isThickLine) return true
  return box.children?.some(hasEntity) ?? false
}

function pickHBoxGaps(valid, stagedHBox) {
  if (!stagedHBox || valid.length < 2) return valid
  let best = valid[0]
  let bestWidth = best.end - best.start
  for (let i = 1; i < valid.length; i++) {
    const w = valid[i].end - valid[i].start
    if (w > bestWidth) {
      best = valid[i]
      bestWidth = w
    }
  }
  return [best]
}

function analyzeOccupied(occupied) {
  if (!occupied.length) {
    return { innerBB: null, gaps: [], minEntityRight: Infinity, maxEntityLeft: -Infinity }
  }
  const byLeft = occupied.toSorted(Box.byLeft)
  let { left, top, right, bottom } = byLeft[0]
  let rightExplicit = byLeft[0].hasExplicitBoundary
  const gaps = []
  for (const box of byLeft.slice(1)) {
    top = Math.min(top, box.top)
    bottom = Math.max(bottom, box.bottom)
    const explicit = box.hasExplicitBoundary
    if (box.left > right) {
      gaps.push({ start: right, end: box.left, seam: false, explicitEdge: rightExplicit || explicit })
    } else if (rightExplicit && explicit && near(box.left, right, PT.CONTACT)) {
      const cut = (right + box.left) / 2
      gaps.push({ start: cut, end: cut, seam: true, explicitEdge: true })
    }
    if (box.right > right) {
      right = box.right
      rightExplicit = explicit
    } else if (box.right === right) {
      rightExplicit ||= explicit
    }
  }
  let minEntityRight = Infinity
  let maxEntityLeft = -Infinity
  for (const box of occupied) {
    if (!hasEntity(box)) continue
    minEntityRight = Math.min(minEntityRight, box.right)
    maxEntityLeft = Math.max(maxEntityLeft, box.left)
  }
  return { innerBB: { left, top, right, bottom }, gaps, minEntityRight, maxEntityLeft }
}

/** 1 行の横並び要素（2 個以上）だけを内包する frame / 非太線 rect かを判定し、透過展開情報を返す */
function unwrapSingleLineContainer(box) {
  if (!box || box.isVBox) return null
  if (box.kind !== 'frame' && !(box.kind === 'rect' && !box.isThickLine)) return null
  const unwrapped = compressBoxes(box)
  if (unwrapped.isVBox) return null
  const occupied = unwrapped.occupiedChildren()
  if (occupied.length < 2) return null

  const byTop = occupied.toSorted(Box.readingOrder)
  let maxBottom = byTop[0].bottom
  for (const item of byTop.slice(1)) {
    if (item.top > maxBottom + PT.CONTACT) return null
    if (item.bottom > maxBottom) maxBottom = item.bottom
  }
  return { container: unwrapped, members: occupied, style: unwrapped.styleAttributes() }
}

/** セル内の描画要素から横方向の隙間（gap / seam）と実体範囲を抽出する */
function analyzeCell(cell) {
  const occupied = cell.occupiedChildren()
  const raw = analyzeOccupied(occupied)

  let hasTransparent = false
  const expanded = []
  for (const box of occupied) {
    const info = unwrapSingleLineContainer(box)
    if (info) {
      expanded.push(...info.members)
      hasTransparent = true
    } else {
      expanded.push(box)
    }
  }

  if (!hasTransparent) {
    return { cell, ...raw, rawGaps: raw.gaps, rawMinEntityRight: raw.minEntityRight, rawMaxEntityLeft: raw.maxEntityLeft }
  }
  const trans = analyzeOccupied(expanded)
  return {
    cell,
    innerBB: raw.innerBB,
    gaps: trans.gaps,
    minEntityRight: trans.minEntityRight,
    maxEntityLeft: trans.maxEntityLeft,
    rawGaps: raw.gaps,
    rawMinEntityRight: raw.minEntityRight,
    rawMaxEntityLeft: raw.maxEntityLeft,
  }
}

/** 2 行の間で共通して縦に貫通できる列分割ギャップを求める */
function intersectGaps(a, b) {
  const result = []
  let i = 0, j = 0
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i].start, b[j].start)
    const end = Math.min(a[i].end, b[j].end)
    if (start < end) {
      result.push({ start, end, seam: false, explicitEdge: Boolean(a[i].explicitEdge || b[j].explicitEdge) })
    } else if (start <= end + PT.ALIGN && (a[i].seam || b[j].seam || (a[i].explicitEdge && b[j].explicitEdge))) {
      const cut = (start + end) / 2
      result.push({ start: cut, end: cut, seam: true, explicitEdge: true })
    }
    if (a[i].end < b[j].end) i++
    else j++
  }
  return result
}

function validGaps(gaps, minEntityRight, maxEntityLeft) {
  if (minEntityRight > maxEntityLeft + PT.ALIGN) return []
  return gaps.filter(({ start, end }) => {
    const cut = (start + end) / 2
    return cut >= minEntityRight - PT.ALIGN && cut <= maxEntityLeft + PT.ALIGN
  })
}

function fitsHorizontally(cell, child) {
  return child.top >= cell.top - PT.CONTACT && child.bottom <= cell.bottom + PT.CONTACT &&
    child.left >= cell.left - PT.ALIGN && child.right <= cell.right + PT.ALIGN
}

function divideHorizontally(children, bounds, cuts, makeCell) {
  let left = bounds.left
  const cells = [...cuts, bounds.right].map((right, index) => {
    const cell = makeCell(index + 1, left, bounds.top, right, bounds.bottom)
    left = right
    return cell
  })
  const outsideCells = []
  const byLeft = children.toSorted(Box.byLeft)
  let index = 0
  for (const child of byLeft) {
    while (index + 1 < cells.length && child.left >= cells[index].right - PT.ALIGN &&
        child.right > cells[index].right + PT.ALIGN) {
      index++
    }
    const cell = cells[index]
    if (cell.contains(child) || fitsHorizontally(cell, child)) cell.children.push(child)
    else outsideCells.push(child)
  }
  for (const cell of cells) cell.children.sort(Box.readingOrder)
  return { cells, outsideCells }
}

function buildHBoxCell(cellId, label, { cell, innerBB }, chosenGaps, { emitGaps = false } = {}) {
  const hboxId = cellId + '/hbox'
  const cuts = chosenGaps.map(({ end }) => end)
  const { cells, outsideCells } = divideHorizontally(cell.children ?? [], innerBB, cuts, (number, left, top, right, bottom) => new Box({
    id: hboxId + '/cell/' + number,
    kind: 'cell',
    label: 'cell#' + number,
    left, top, right, bottom,
    children: [],
  }))

  let hboxChildren = cells
  if (emitGaps) {
    const gapNodes = []
    const tightened = cells.map((c, idx) => {
      const gap = chosenGaps[idx]
      if (gap && gap.end - gap.start > PT.CONTACT) {
        const w = gap.end - gap.start
        gapNodes.push(new Box({
          id: hboxId + '/gap/' + (idx + 1),
          kind: 'gap',
          orientation: 'vertical',
          label: `空白列 (${Math.round(w * 10) / 10}pt)`,
          left: gap.start,
          top: innerBB.top,
          right: gap.end,
          bottom: innerBB.bottom,
        }))
        return c.with({ right: gap.start })
      }
      return c
    })
    hboxChildren = [...tightened, ...gapNodes].sort(Box.byLeft)
  }

  const hbox = new Box({ id: hboxId, kind: 'hbox', label: 'HBox', ...innerBB, children: hboxChildren })
  return cell.with({ id: cellId, label, children: [hbox, ...outsideCells].sort(Box.readingOrder) })
}

function buildTableCell(cellId, label, analyses, cuts) {
  const firstCell = analyses[0].cell
  const lastCell = analyses.at(-1).cell
  const tableId = cellId + '/table'
  const left = Math.min(...analyses.map(a => a.innerBB.left))
  const right = Math.max(...analyses.map(a => a.innerBB.right))
  const top = analyses[0].innerBB.top
  const bottom = Math.max(...analyses.map(a => a.innerBB.bottom))
  const outsideTable = []
  const rows = analyses.map(({ cell }, rowIndex) => {
    const y = rowIndex + 1
    const rowId = tableId + '/tr/' + y
    const rowTop = rowIndex === 0 ? top : cell.top
    const rowBottom = rowIndex === analyses.length - 1 ? bottom : cell.bottom
    const bounds = { left, top: rowTop, right, bottom: rowBottom }
    const splitContainers = []
    const rowChildren = []
    for (const child of cell.children ?? []) {
      const cutInside = cuts.some(cut => cut > child.left + PT.ALIGN && cut < child.right - PT.ALIGN)
      const info = cutInside ? unwrapSingleLineContainer(child) : null
      if (info) {
        rowChildren.push(...info.members)
        splitContainers.push({ left: child.left, right: child.right, style: info.style })
      } else {
        rowChildren.push(child)
      }
    }
    const { cells, outsideCells } = divideHorizontally(rowChildren, bounds, cuts, (x, cLeft, cTop, cRight, cBottom) => new Box({
      id: rowId + '/td/' + x,
      kind: 'td',
      label: 'td#' + y + '-' + x,
      left: cLeft, top: cTop, right: cRight, bottom: cBottom,
      children: [],
    }))
    const styledCells = splitContainers.length
      ? cells.map(td => {
        const inherited = splitContainers.find(sc => td.centerX >= sc.left - PT.ALIGN && td.centerX <= sc.right + PT.ALIGN)
        return inherited && Object.keys(inherited.style).length ? td.with(inherited.style) : td
      })
      : cells
    outsideTable.push(...outsideCells)
    return new Box({ id: rowId, kind: 'tr', label: 'tr#' + y, ...cell.styleAttributes(), ...bounds, children: styledCells })
  })
  const table = new Box({ id: tableId, kind: 'table', label: 'Table', left, top, right, bottom, children: rows })
  return new Box({
    id: cellId,
    kind: 'cell',
    label,
    left: firstCell.left,
    top: firstCell.top,
    right: firstCell.right,
    bottom: lastCell.bottom,
    children: [table, ...outsideTable].sort(Box.readingOrder),
  })
}

function isLineOnlyCell(node) {
  if (node.kind !== 'cell') return false
  const info = node.occupiedBounds()
  return Boolean(info && info.occupied.every(box => box.isBorderLine))
}

/** 罫線・太線だけを含む行セルを、上下でより近いデータセルへ吸収する */
function absorbLineCells(vbox) {
  const children = vbox.children ?? []
  const cellIndices = []
  children.forEach((node, index) => { if (node.kind === 'cell') cellIndices.push(index) })
  if (cellIndices.length < 2) return vbox

  const lineCells = new Set(cellIndices.filter(index => isLineOnlyCell(children[index])))
  if (!lineCells.size) return vbox

  const absorbedByTarget = new Map()
  for (let pos = 0; pos < cellIndices.length; pos++) {
    const index = cellIndices[pos]
    if (!lineCells.has(index)) continue
    const lineBounds = children[index].occupiedBounds()

    let prevIndex = null
    for (let p = pos - 1; p >= 0; p--) {
      if (!lineCells.has(cellIndices[p])) { prevIndex = cellIndices[p]; break }
    }
    let nextIndex = null
    for (let p = pos + 1; p < cellIndices.length; p++) {
      if (!lineCells.has(cellIndices[p])) { nextIndex = cellIndices[p]; break }
    }
    if (prevIndex === null && nextIndex === null) continue

    const prevBounds = prevIndex !== null ? children[prevIndex].occupiedBounds() : null
    const nextBounds = nextIndex !== null ? children[nextIndex].occupiedBounds() : null
    const upGap = prevBounds ? Math.max(0, lineBounds.top - prevBounds.bottom) : Infinity
    const downGap = nextBounds ? Math.max(0, nextBounds.top - lineBounds.bottom) : Infinity
    const targetIndex = upGap <= downGap ? prevIndex : nextIndex

    if (!absorbedByTarget.has(targetIndex)) absorbedByTarget.set(targetIndex, [])
    absorbedByTarget.get(targetIndex).push({ cell: children[index], bounds: lineBounds })
  }

  let cellNumber = 0
  const updated = []
  for (let i = 0; i < children.length; i++) {
    if (lineCells.has(i)) continue
    let node = children[i]
    if (node.kind === 'cell') {
      const absorbed = absorbedByTarget.get(i)
      if (absorbed?.length) {
        let { left, top, right, bottom } = node
        for (const { cell } of absorbed) {
          top = Math.min(top, cell.top)
          bottom = Math.max(bottom, cell.bottom)
        }
        const members = node.children ?? []
        const hasFrame = node.border || members.some(child => child.kind === 'frame')
        node = hasFrame
          ? node.with({ left, top, right, bottom })
          : node.with({ left, top, right, bottom, border: true })
      }
      node = node.with({ label: 'cell#' + (++cellNumber) })
    }
    updated.push(node)
  }
  return vbox.with({ children: updated.sort(Box.readingOrder) })
}

/** 全行の横裁断候補（analyzeCell 結果）から、共通空白列数 × 行数の大きい最適 Table 区間を非重複で選ぶ */
function selectTableRuns(analyses) {
  const n = analyses.length
  if (n < 2) return []

  const candidates = []
  for (let start = 0; start < n - 1; start++) {
    const first = analyses[start]
    if (!first.gaps.length || !first.innerBB) continue

    let shared = first.gaps
    let minRight = first.minEntityRight
    let maxLeft = first.maxEntityLeft
    const rowGaps = []
    let end = start + 1

    while (end < n) {
      const prev = analyses[end - 1]
      const next = analyses[end]
      if (!next.gaps.length || !next.innerBB) break

      const vGap = Math.max(0, next.innerBB.top - prev.innerBB.bottom)
      const nextMinRight = Math.max(minRight, next.minEntityRight)
      const nextMaxLeft = Math.min(maxLeft, next.maxEntityLeft)
      const nextShared = validGaps(intersectGaps(shared, next.gaps), nextMinRight, nextMaxLeft)
      const runLength = end - start
      if (!nextShared.length || (runLength >= 2 && nextShared.length < shared.length)) break

      shared = nextShared
      minRight = nextMinRight
      maxLeft = nextMaxLeft
      rowGaps.push(vGap)
      end++
    }

    const rowCount = end - start
    if (rowCount < 2) continue

    // 先頭行だけが極端に大きな縦ギャップを挟んで離れている場合（例: 合計金額 + 大余白 + 明細表）は棄却
    if (rowCount >= 3) {
      const restMed = median(rowGaps.slice(1))
      if (rowGaps[0] > Math.max(restMed * 2.5, 20)) continue
    }

    // 各列境界が少なくとも 1 行の「枠を透過しない素のギャップ」で裏付けられていること（独立した 2 枠同士の誤結合防止）
    const slice = analyses.slice(start, end)
    const backedShared = shared.filter(gap =>
      slice.some(row => row.rawGaps.some(rg => Math.max(gap.start, rg.start) <= Math.min(gap.end, rg.end) + PT.ALIGN)),
    )
    if (!backedShared.length) continue
    // 行全体が 1 枚の単一枠（rawGaps なし）を透過して巻き込むのは、3 列以上（境界 2 本以上）の明確な表のみに限定する
    if (backedShared.length < 2 && slice.some(row => !row.rawGaps.length)) continue

    candidates.push({
      start,
      end,
      shared: backedShared,
      rowCount,
      score: backedShared.length * rowCount,
    })
  }

  if (!candidates.length) return []

  candidates.sort((a, b) =>
    b.score - a.score ||
    b.shared.length - a.shared.length ||
    b.rowCount - a.rowCount ||
    a.start - b.start,
  )

  const selected = []
  for (const cand of candidates) {
    if (selected.some(s => cand.start < s.end && cand.end > s.start)) continue
    selected.push(cand)
  }
  return selected.sort((a, b) => a.start - b.start)
}

/** VBox 内の全行を先に横解析し、最適な Table 区間を確定したあと残りの行を HBox 化する */
function divideVBoxChildren(vbox, { enableHBox = true, enableTable = true, stagedHBox = true, emitGaps = false } = {}) {
  const absorbed = absorbLineCells(vbox)
  const rawChildren = (absorbed.children ?? []).map(child => child.kind === 'cell' ? compressBoxes(child) : child)
  const nonCells = rawChildren.filter(node => node.kind !== 'cell')
  const cells = rawChildren.filter(node => node.kind === 'cell')

  const analyses = cells.map(analyzeCell)
  const tableRuns = enableTable ? selectTableRuns(analyses) : []
  const tableByStart = new Map(tableRuns.map(run => [run.start, run]))

  const tableRanges = []
  const resultCells = []
  let cellNumber = 0
  let i = 0
  while (i < analyses.length) {
    const number = ++cellNumber
    const cellId = vbox.id + '/cell/' + number
    const label = 'cell#' + number
    const run = tableByStart.get(i)
    if (run) {
      const cuts = run.shared.map(({ start, end }) => (start + end) / 2)
      const tableCell = buildTableCell(cellId, label, analyses.slice(run.start, run.end), cuts)
      tableRanges.push({ top: tableCell.top, bottom: tableCell.bottom })
      resultCells.push(tableCell)
      i = run.end
    } else {
      const first = analyses[i]
      const valid = enableHBox ? validGaps(first.rawGaps, first.rawMinEntityRight, first.rawMaxEntityLeft) : []
      if (valid.length) {
        const chosen = pickHBoxGaps(valid, stagedHBox)
        resultCells.push(buildHBoxCell(cellId, label, first, chosen, { emitGaps }))
      } else {
        resultCells.push(first.cell.with({ id: cellId, label }))
      }
      i++
    }
  }

  // Table に束ねられた行範囲の内部にある空白行 gap は重複するため除外する
  const keptNonCells = tableRanges.length
    ? nonCells.filter(node =>
      node.kind !== 'gap' ||
      !tableRanges.some(r => node.top >= r.top - PT.CONTACT && node.bottom <= r.bottom + PT.CONTACT))
    : nonCells

  return absorbed.with({ children: [...keptNonCells, ...resultCells].sort(Box.readingOrder) })
}

const splittableKinds = new Set(['page', 'cell', 'td', 'frame', 'rect'])

function flattenHBox(hbox) {
  const expanded = []
  let changed = false
  for (const child of hbox.children ?? []) {
    if (child.kind !== 'cell') {
      expanded.push(child)
      continue
    }
    const compressed = compressBoxes(child)
    if (compressed.children?.length === 1 && compressed.children[0].kind === 'hbox') {
      const innerHBox = compressed.children[0]
      const inherited = compressed.styleAttributes()
      for (const innerChild of innerHBox.children ?? []) {
        expanded.push(innerChild.kind === 'cell' ? new Box({ ...inherited, ...innerChild }) : innerChild)
      }
      changed = true
    } else {
      expanded.push(child)
    }
  }
  if (!changed) return hbox
  let number = 0
  const renumbered = expanded.map(child =>
    child.kind === 'cell'
      ? child.with({
        id: hbox.id + '/cell/' + (++number),
        label: child.isVBox ? child.label : 'cell#' + number,
      })
      : child)
  return hbox.with({ children: renumbered })
}

function divideRecursive(node, options) {
  const {
    enableHBox = true,
    enableTable = true,
    enableVBox = true,
    stagedHBox = true,
    emitGaps = false,
  } = options
  if (!node.children?.length || node.kind === 'text' || node.kind === 'path' || node.kind === 'thick-line') {
    return node
  }
  if (node._crystallized) return node

  if (node.isVBox) {
    const divided = divideVBoxChildren(node, options)
    return divided.with({ children: divided.children.map(child => divideRecursive(child, options)) })
  }

  if (node.kind === 'hbox') {
    return flattenHBox(node.with({ children: node.children.map(child => divideRecursive(child, options)) }))
  }

  if (node.kind === 'table' || node.kind === 'tr') {
    return node.with({ children: node.children.map(child => divideRecursive(child, options)) })
  }

  if (splittableKinds.has(node.kind) && !node.isThickLine) {
    const compressed = compressBoxes(node)
    if (compressed.children?.length >= 2) {
      // まず縦分割（VBox）を試し、できなければ横分割（HBox）を試す
      if (enableVBox) {
        const vertical = divideNodeVertically(compressed, { emitGaps })
        if (vertical !== compressed) {
          const divided = divideVBoxChildren(vertical, options)
          return divided.with({ children: divided.children.map(child => divideRecursive(child, options)) })
        }
      }
      if (enableHBox) {
        const analysis = analyzeCell(compressed)
        const valid = validGaps(analysis.gaps, analysis.minEntityRight, analysis.maxEntityLeft)
        if (valid.length) {
          const chosen = pickHBoxGaps(valid, stagedHBox)
          const hboxCell = buildHBoxCell(compressed.id, compressed.label, analysis, chosen, { emitGaps })
          const totalOccupied = (compressed.children ?? []).filter(c => !c.isUnpainted).length
          const hbox = hboxCell.children.find(c => c.kind === 'hbox')
          const maxCellOccupied = Math.max(
            0,
            ...(hbox?.children ?? [])
              .filter(c => c.kind === 'cell')
              .map(c => (c.children ?? []).filter(ch => !ch.isUnpainted).length),
          )
          if (maxCellOccupied < totalOccupied) {
            return hboxCell.with({ children: hboxCell.children.map(child => divideRecursive(child, options)) })
          }
        }
      }
    }
    return compressed.with({ children: (compressed.children ?? []).map(child => divideRecursive(child, options)) })
  }

  return node.with({ children: node.children.map(child => divideRecursive(child, options)) })
}

export function divideHorizontalBoxes(page, options = {}) {
  const { enableHBox = true, enableTable = true } = options
  if (!enableHBox && !enableTable) return page
  return divideRecursive(page, options)
}

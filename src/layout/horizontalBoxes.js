import { Box, ENTITY_KINDS } from './Box.js'
import { near } from './axis.js'
import { PT } from './tolerances.js'
import { compressBoxes } from './compressBoxes.js'
import { divideNodeVertically } from './verticalBoxes.js'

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

/** セル内の描画要素から横方向の隙間（gap / seam）と実体範囲を抽出する */
function analyzeCell(cell) {
  const occupied = cell.occupiedChildren()
  if (!occupied.length) {
    return { cell, innerBB: null, gaps: [], minEntityRight: Infinity, maxEntityLeft: -Infinity }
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
      gaps.push({ start: right, end: box.left, seam: false })
    } else if (rightExplicit && explicit && near(box.left, right, PT.CONTACT)) {
      const cut = (right + box.left) / 2
      gaps.push({ start: cut, end: cut, seam: true })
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
  return { cell, innerBB: { left, top, right, bottom }, gaps, minEntityRight, maxEntityLeft }
}

/** 2 行の間で共通して縦に貫通できる列分割ギャップを求める */
function intersectGaps(a, b) {
  const result = []
  let i = 0, j = 0
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i].start, b[j].start)
    const end = Math.min(a[i].end, b[j].end)
    if (start < end) {
      result.push({ start, end, seam: false })
    } else if (start <= end + PT.ALIGN && (a[i].seam || b[j].seam)) {
      const cut = (start + end) / 2
      result.push({ start: cut, end: cut, seam: true })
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
    const { cells, outsideCells } = divideHorizontally(cell.children ?? [], bounds, cuts, (x, cLeft, cTop, cRight, cBottom) => new Box({
      id: rowId + '/td/' + x,
      kind: 'td',
      label: 'td#' + y + '-' + x,
      left: cLeft, top: cTop, right: cRight, bottom: cBottom,
      children: [],
    }))
    outsideTable.push(...outsideCells)
    return new Box({ id: rowId, kind: 'tr', label: 'tr#' + y, ...cell.styleAttributes(), ...bounds, children: cells })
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

function medianValue(values) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** フラットに横裁断された HBox 行セルから、空白列（gap / seam）と実体範囲を抽出する */
function extractRowSpec(flatHBoxCell, rawAnalysis) {
  const occupied = flatHBoxCell.occupiedChildren()
  const hbox = occupied.find(child => child.kind === 'hbox') ?? null
  if (!hbox) {
    return {
      rawAnalysis,
      innerBB: rawAnalysis.innerBB,
      gaps: rawAnalysis.gaps,
      minEntityRight: rawAnalysis.minEntityRight,
      maxEntityLeft: rawAnalysis.maxEntityLeft,
    }
  }

  const slots = (hbox.children ?? [])
    .filter(child => !child.isUnpainted)
    .map(child => {
      const bounds = child.kind === 'cell' ? child.occupiedBounds() : null
      const box = bounds ?? child
      const members = bounds ? bounds.occupied : [child]
      const leftExplicit = members.some(m => m.hasExplicitBoundary && near(m.left, box.left, PT.CONTACT))
      const rightExplicit = members.some(m => m.hasExplicitBoundary && near(m.right, box.right, PT.CONTACT))
      return {
        left: box.left,
        top: box.top,
        right: box.right,
        bottom: box.bottom,
        leftExplicit,
        rightExplicit,
        entity: hasEntity(child),
      }
    })
    .filter(slot => slot.left < slot.right && slot.top < slot.bottom)
    .sort((a, b) => a.left - b.left || a.top - b.top)

  if (slots.length < 2) {
    return {
      rawAnalysis,
      innerBB: rawAnalysis.innerBB,
      gaps: rawAnalysis.gaps,
      minEntityRight: rawAnalysis.minEntityRight,
      maxEntityLeft: rawAnalysis.maxEntityLeft,
    }
  }

  let { left, top, right, bottom } = slots[0]
  let rightExplicit = slots[0].rightExplicit
  const gaps = []
  for (const slot of slots.slice(1)) {
    top = Math.min(top, slot.top)
    bottom = Math.max(bottom, slot.bottom)
    if (slot.left > right) {
      gaps.push({ start: right, end: slot.left, seam: false })
    } else if (rightExplicit && slot.leftExplicit && near(slot.left, right, PT.CONTACT)) {
      const cut = (right + slot.left) / 2
      gaps.push({ start: cut, end: cut, seam: true })
    }
    if (slot.right > right) {
      right = slot.right
      rightExplicit = slot.rightExplicit
    } else if (slot.right === right) {
      rightExplicit ||= slot.rightExplicit
    }
  }

  let minEntityRight = Infinity
  let maxEntityLeft = -Infinity
  for (const slot of slots) {
    if (!slot.entity) continue
    minEntityRight = Math.min(minEntityRight, slot.right)
    maxEntityLeft = Math.max(maxEntityLeft, slot.left)
  }

  return {
    rawAnalysis,
    innerBB: { left, top, right, bottom },
    gaps,
    minEntityRight,
    maxEntityLeft,
  }
}

/** 裁断済み行群の空白列（gap）の共通集合から、非重複の最適 Table 区間を選ぶ */
function selectTableRuns(rowSpecs) {
  const n = rowSpecs.length
  if (n < 2) return []

  const candidates = []
  for (let start = 0; start < n - 1; start++) {
    const first = rowSpecs[start]
    if (!first.gaps.length || !first.innerBB) continue

    let shared = first.gaps
    let minRight = first.minEntityRight
    let maxLeft = first.maxEntityLeft
    const rowGaps = []
    let end = start + 1

    while (end < n) {
      const prev = rowSpecs[end - 1]
      const next = rowSpecs[end]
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

    // 先頭行だけが極端に大きな縦ギャップを挟んで離れている場合（例: 合計金額 + 大余白 + 明細表）は、
    // 残りの区間だけで Table になるなら先頭行を含めない
    if (rowCount >= 3) {
      const restMed = medianValue(rowGaps.slice(1))
      if (rowGaps[0] > Math.max(restMed * 2.5, 20)) continue
    }

    candidates.push({
      start,
      end,
      shared,
      rowCount,
      score: shared.length * rowCount,
    })
  }

  if (!candidates.length) return []

  // 列数（共通ギャップ本数）× 行数の大きい表から優先して非重複に確定する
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

/**
 * 3 段階で VBox 内の行セルを横分割・表化する:
 *   1. 各行をフラットに HBox 裁断し、空白列（gap）を抽出する
 *   2. 並んだ HBox 群の空白列の共通集合から、最適な Table 区間を選ぶ
 *   3. Table 区間は Table 化、残りの単独行は HBox（stagedHBox 含む）として確定し内部を再帰分割する
 */
function divideVBoxChildren(vbox, options) {
  const { enableHBox = true, enableTable = true, stagedHBox = true, emitGaps = false } = options
  const absorbed = absorbLineCells(vbox)
  const rawChildren = (absorbed.children ?? []).map(child => child.kind === 'cell' ? compressBoxes(child) : child)
  const nonCells = rawChildren.filter(node => node.kind !== 'cell')
  const cells = rawChildren.filter(node => node.kind === 'cell')

  // フェーズ 1: 各行をフラットに横裁断（HBox 化）して空白列（gap）を得る
  const rowSpecs = cells.map((node, idx) => {
    const rawAnalysis = analyzeCell(node)
    const valid = enableHBox ? validGaps(rawAnalysis.gaps, rawAnalysis.minEntityRight, rawAnalysis.maxEntityLeft) : []
    const flatHBoxCell = valid.length
      ? buildHBoxCell(`${vbox.id}/cell/${idx + 1}`, `cell#${idx + 1}`, rawAnalysis, valid, { emitGaps })
      : node
    return extractRowSpec(flatHBoxCell, rawAnalysis)
  })

  // フェーズ 2: HBox 群の空白列（gap）から最適な Table 区間を選ぶ
  const tableRuns = enableTable ? selectTableRuns(rowSpecs) : []
  const tableByStart = new Map(tableRuns.map(run => [run.start, run]))

  // フェーズ 3: Table 区間と単独 HBox 行を確定し、内部を再帰分割する
  const tableRanges = []
  const resultCells = []
  let cellNumber = 0
  let i = 0
  while (i < rowSpecs.length) {
    const number = ++cellNumber
    const cellId = vbox.id + '/cell/' + number
    const label = 'cell#' + number
    const run = tableByStart.get(i)
    if (run) {
      const slice = rowSpecs.slice(run.start, run.end).map(spec => spec.rawAnalysis)
      const cuts = run.shared.map(({ start, end }) => (start + end) / 2)
      const tableCell = buildTableCell(cellId, label, slice, cuts)
      const recurredTable = tableCell.with({
        children: tableCell.children.map(child => divideRecursive(child, options)),
      })
      tableRanges.push({ top: recurredTable.top, bottom: recurredTable.bottom })
      resultCells.push(recurredTable)
      i = run.end
    } else {
      const rawAnalysis = rowSpecs[i].rawAnalysis
      const valid = enableHBox ? validGaps(rawAnalysis.gaps, rawAnalysis.minEntityRight, rawAnalysis.maxEntityLeft) : []
      let rowCell
      if (valid.length) {
        const chosen = pickHBoxGaps(valid, stagedHBox)
        rowCell = buildHBoxCell(cellId, label, rawAnalysis, chosen, { emitGaps })
      } else {
        rowCell = rawAnalysis.cell.with({ id: cellId, label })
      }
      resultCells.push(rowCell.with({ children: (rowCell.children ?? []).map(child => divideRecursive(child, options)) }))
      i++
    }
  }

  // Table に束ねられた行範囲の内部にある空白行 gap は重複するため除外する
  const keptNonCells = tableRanges.length
    ? nonCells.filter(node =>
      node.kind !== 'gap' ||
      !tableRanges.some(r => node.top >= r.top - PT.CONTACT && node.bottom <= r.bottom + PT.CONTACT))
    : nonCells

  const recurredNonCells = keptNonCells.map(child => divideRecursive(child, options))
  return absorbed.with({ children: [...recurredNonCells, ...resultCells].sort(Box.readingOrder) })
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
    return divideVBoxChildren(node, options)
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
          return divideVBoxChildren(vertical, options)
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

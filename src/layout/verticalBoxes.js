import { Box } from './Box.js'
import { near } from './axis.js'
import { PT } from './tolerances.js'

/** 描画要素群を Y 方向の重なりで帯（バンド）に分割し、外接矩形 innerBB も返す */
function findHorizontalBands(occupied) {
  const first = occupied[0]
  let { left, top, right, bottom } = first
  const bands = []
  let current = {
    top: first.top,
    bottom: first.bottom,
    topExplicit: first.hasExplicitBoundary,
    bottomExplicit: first.hasExplicitBoundary,
  }
  for (const box of occupied.slice(1)) {
    left = Math.min(left, box.left)
    right = Math.max(right, box.right)
    bottom = Math.max(bottom, box.bottom)
    const explicit = box.hasExplicitBoundary
    const separatedByGap = box.top > current.bottom
    const separatedBySeam = current.bottomExplicit && explicit && near(box.top, current.bottom, PT.CONTACT)
    if (separatedByGap || separatedBySeam) {
      bands.push(current)
      current = {
        top: box.top,
        bottom: box.bottom,
        topExplicit: explicit,
        bottomExplicit: explicit,
      }
    } else {
      if (box.top === current.top) current.topExplicit ||= explicit
      if (box.bottom > current.bottom) {
        current.bottom = box.bottom
        current.bottomExplicit = explicit
      } else if (box.bottom === current.bottom) {
        current.bottomExplicit ||= explicit
      }
    }
  }
  bands.push(current)
  return { innerBB: { left, top, right, bottom }, bands }
}

/** 帯と帯の隙間を、明示境界の有無に応じてセルの上下端へ配分する */
function bandCellRanges(bands) {
  const ranges = bands.map(({ top, bottom }) => ({ top, bottom }))
  for (let i = 1; i < bands.length; i++) {
    const prev = bands[i - 1], next = bands[i]
    if (!prev.bottomExplicit && !next.topExplicit) {
      const mid = (prev.bottom + next.top) / 2
      ranges[i - 1].bottom = mid
      ranges[i].top = mid
    } else if (!prev.bottomExplicit && next.topExplicit) {
      ranges[i - 1].bottom = next.top
    } else if (prev.bottomExplicit && !next.topExplicit) {
      ranges[i].top = prev.bottom
    }
  }
  return ranges
}

function divideIntoCells(parent, innerBB, bands, children, { emitGaps = false } = {}) {
  const ranges = emitGaps
    ? bands.map(({ top, bottom }) => ({ top, bottom }))
    : bandCellRanges(bands)

  const cells = ranges.map(({ top, bottom }, index) => {
    const number = index + 1
    return new Box({
      id: parent.id + '/cell/' + number,
      kind: 'cell',
      label: 'cell#' + number,
      left: innerBB.left,
      top,
      right: innerBB.right,
      bottom,
      children: [],
    })
  })

  const gaps = []
  if (emitGaps) {
    for (let i = 1; i < bands.length; i++) {
      const prev = bands[i - 1]
      const next = bands[i]
      const height = next.top - prev.bottom
      if (height > PT.CONTACT) {
        gaps.push(new Box({
          id: parent.id + '/gap/' + i,
          kind: 'gap',
          orientation: 'horizontal',
          label: `空白行 (${Math.round(height * 10) / 10}pt)`,
          left: innerBB.left,
          top: prev.bottom,
          right: innerBB.right,
          bottom: next.top,
        }))
      }
    }
  }

  const outsideCells = []
  let index = 0
  for (const child of children) {
    while (index + 1 < cells.length &&
      ((child.top >= cells[index].bottom && (child.bottom > cells[index].bottom || cells[index].height > 0)) ||
        (child.top >= cells[index].bottom - PT.CONTACT && child.bottom > cells[index].bottom + PT.CONTACT))) {
      index++
    }
    const cell = cells[index]
    if (cell.contains(child)) cell.children.push(child)
    else outsideCells.push(child)
  }
  return [...cells, ...gaps, ...outsideCells].sort(Box.readingOrder)
}

/** 単一コンテナの子要素を縦方向（VBox）に分割する */
export function divideNodeVertically(box, { emitGaps = false } = {}) {
  const members = box.children ?? []
  if (members.length < 2) return box
  const ordered = members.toSorted(Box.readingOrder)
  const occupied = ordered.filter(node => !node.isUnpainted)
  if (!occupied.length) return box
  const { innerBB, bands } = findHorizontalBands(occupied)
  if (bands.length < 2) return box
  const divided = divideIntoCells(box, innerBB, bands, ordered, { emitGaps })
  // 単一セルに元の全描画要素がそのまま残る場合は実質分割できていないため打ち切る（無限再帰防止）
  const maxCellOccupied = Math.max(
    0,
    ...divided
      .filter(node => node.kind === 'cell')
      .map(cell => (cell.children ?? []).filter(child => !child.isUnpainted).length),
  )
  if (maxCellOccupied >= occupied.length) return box
  return box.with({
    label: box.kind === 'td' ? box.label : 'VBox',
    layout: 'VBox',
    innerBB,
    children: divided,
  })
}

function frameContainsRect(frame, rect) {
  return frame.kind === 'frame' && rect.kind === 'rect' && !rect.isThickLine &&
    frame.contains(rect, PT.ALIGN)
}

/** 矩形・枠線の包含ツリーを構築し、各コンテナを縦方向（VBox）に分割する */
export function divideVerticalBoxes(page, { enableContainment = true, enableVBox = true, emitGaps = false } = {}) {
  const rectangles = enableContainment
    ? page.children
      .filter(box => (box.kind === 'rect' || box.kind === 'frame') && box.area > 0)
      .toSorted((a, b) => b.area - a.area || (a.kind === 'frame' ? -1 : 1))
    : []
  const contents = new Map([page, ...rectangles].map(box => [box, []]))
  for (const node of page.children) {
    const parent = enableContainment
      ? (rectangles.findLast(rect =>
        rect !== node &&
        ((rect.contains(node) && (!node.contains(rect) || (rect.kind === 'frame' && node.kind !== 'frame'))) ||
          frameContainsRect(rect, node))) ?? page)
      : page
    contents.get(parent).push(node)
  }

  function divide(box) {
    const members = contents.get(box)
    if (!members?.length) return box

    members.sort(Box.readingOrder)
    const occupied = members.filter(node => !node.isUnpainted)
    const children = members.map(divide)
    if (!enableVBox) return box.with({ children })
    const partition = occupied.length ? findHorizontalBands(occupied) : null
    if (!partition) return box.with({ children })
    const { innerBB, bands } = partition
    if (bands.length < 2) return box.with({ innerBB, children })
    return box.with({
      label: 'VBox',
      layout: 'VBox',
      innerBB,
      children: divideIntoCells(box, innerBB, bands, children, { emitGaps }),
    })
  }

  return divide(page)
}

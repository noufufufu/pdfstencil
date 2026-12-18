import { Box } from './Box.js'
import { intervalOverlap } from './axis.js'
import { findPeriodicGroups } from './rhythm.js'

const MIN_FRAME_WIDTH = 10
const MIN_FRAME_HEIGHT = 8

function isMeaningfulRect(node) {
  return node.kind === 'rect' && !node.isThickLine &&
    node.width >= MIN_FRAME_WIDTH && node.height >= MIN_FRAME_HEIGHT
}

function summarizeCell(cell) {
  const occupied = cell.occupiedBounds()
  if (!occupied) return null
  const direct = cell.occupiedChildren()
  const nonBorder = direct.filter(c => !c.isBorderLine)

  let hasFrame = Boolean(cell.border)
  let primaryKind = 'leaf'

  if (nonBorder.some(c => c.kind === 'table')) {
    primaryKind = 'table'
  } else if (nonBorder.some(c => c.kind === 'frame')) {
    primaryKind = 'frame'
    hasFrame = true
  } else if (nonBorder.some(isMeaningfulRect)) {
    primaryKind = 'rect'
    hasFrame = true
  } else if (nonBorder.some(c => c.kind === 'hbox')) {
    primaryKind = 'hbox'
  } else if (nonBorder.some(c => c.isVBox || c.kind === 'group' || c.kind === 'repeat')) {
    primaryKind = 'vbox'
  } else if (nonBorder.some(c => c.kind === 'text')) {
    primaryKind = 'text'
  }

  return {
    cell,
    left: occupied.left,
    top: occupied.top,
    right: occupied.right,
    bottom: occupied.bottom,
    width: occupied.right - occupied.left,
    height: occupied.bottom - occupied.top,
    centerX: (occupied.left + occupied.right) / 2,
    hasFrame,
    primaryKind,
  }
}

function isSimilarCell(a, b) {
  if (!a || !b) return false
  if (a.hasFrame !== b.hasFrame) return false
  if (a.primaryKind !== b.primaryKind) return false

  const minW = Math.min(a.width, b.width)
  const maxW = Math.max(a.width, b.width)
  if (minW <= 0 || maxW > Math.max(minW * 2.5, 48)) return false

  const minH = Math.min(a.height, b.height)
  const maxH = Math.max(a.height, b.height)
  if (minH <= 0 || maxH > Math.max(minH * 3.0, 24)) return false

  const alignTol = Math.max(12, minW * 0.12)
  const edgeAligned =
    Math.abs(a.left - b.left) <= alignTol ||
    Math.abs(a.right - b.right) <= alignTol ||
    Math.abs(a.centerX - b.centerX) <= alignTol
  if (!edgeAligned) return false

  return intervalOverlap(a.left, a.right, b.left, b.right) > minW * 0.5
}

function isSingleRepeatableCell(info) {
  if (!info) return false
  return info.hasFrame || info.primaryKind === 'vbox'
}

function buildGroupNode(repeatId, groupNumber, sliceInfos, sliceGaps) {
  const groupId = `${repeatId}/group/${groupNumber}`
  const bounds = Box.unionBounds(sliceInfos)
  const children = []
  for (let i = 0; i < sliceInfos.length; i++) {
    const info = sliceInfos[i]
    const cellNumber = i + 1
    const trimmedCell = info.cell.with({
      id: `${groupId}/cell/${cellNumber}`,
      label: `cell#${cellNumber}`,
      left: Math.min(bounds.left, info.left),
      right: Math.max(bounds.right, info.right),
    })
    children.push(trimmedCell)
    if (i < sliceGaps.length && sliceGaps[i]) {
      children.push(sliceGaps[i].with({ left: bounds.left, right: bounds.right }))
    }
  }
  return new Box({
    id: groupId,
    kind: 'group',
    layout: 'VBox',
    label: `group#${groupNumber}`,
    left: bounds.left,
    top: bounds.top,
    right: bounds.right,
    bottom: bounds.bottom,
    children: children.sort(Box.readingOrder),
  })
}

function buildRepeatNode(parentId, repeatIndex, segInfos, segGaps, range) {
  const repeatId = `${parentId}/repeat/${repeatIndex}`
  const groups = []
  const boundaryGaps = []

  for (let r = 0; r < range.repeats; r++) {
    const gStart = range.start + r * range.period
    const gEnd = gStart + range.period
    const sliceInfos = segInfos.slice(gStart, gEnd)
    const sliceGaps = segGaps.slice(gStart, gEnd - 1)
    groups.push(buildGroupNode(repeatId, r + 1, sliceInfos, sliceGaps))
    if (r < range.repeats - 1) {
      const bGap = segGaps[gEnd - 1]
      if (bGap) boundaryGaps.push(bGap)
    }
  }

  const bounds = Box.unionBounds(groups)
  const children = [...groups]
  for (const bGap of boundaryGaps) {
    children.push(bGap.with({ left: bounds.left, right: bounds.right }))
  }

  return new Box({
    id: repeatId,
    kind: 'repeat',
    layout: 'VBox',
    label: `Repeat (${groups.length}件)`,
    period: range.period,
    left: bounds.left,
    top: bounds.top,
    right: bounds.right,
    bottom: bounds.bottom,
    children: children.sort(Box.readingOrder),
  })
}

/**
 * 確定した VBox 内の cell + gap 列に対し、空間概念 rhythm.js の findPeriodicGroups を適用し、
 * 3 回以上反復する規則的な集まりを 2 層（repeat > group）へ切り抜く。
 */
export function groupRepeatingBlocks(node) {
  if (!node?.children?.length) return node
  if (node.kind === 'text' || node.kind === 'path' || node.kind === 'thick-line' || node.kind === 'table' || node.kind === 'tr') {
    return node
  }

  const recurred = node.children.map(groupRepeatingBlocks)
  if (!node.isVBox || node.kind === 'repeat' || node.kind === 'group') {
    return node.with({ children: recurred })
  }

  const ordered = recurred.toSorted(Box.readingOrder)
  const output = []
  let segInfos = []
  let segGaps = []
  let pendingGap = null
  let repeatCount = 0
  let anyChanged = false

  function flushSegment() {
    if (!segInfos.length) {
      if (pendingGap) {
        output.push(pendingGap)
        pendingGap = null
      }
      return
    }

    const numericGaps = []
    for (let i = 0; i < segInfos.length - 1; i++) {
      const gNode = segGaps[i]
      numericGaps.push(gNode ? gNode.height : Math.max(0, segInfos[i + 1].top - segInfos[i].bottom))
    }

    const ranges = findPeriodicGroups(segInfos, numericGaps, {
      isSimilar: isSimilarCell,
      isSingleRepeatable: isSingleRepeatableCell,
      minRepeats: 3,
      maxPeriod: 4,
    })

    if (!ranges.length) {
      for (let i = 0; i < segInfos.length; i++) {
        output.push(segInfos[i].cell)
        if (i < segGaps.length && segGaps[i]) output.push(segGaps[i])
      }
    } else {
      anyChanged = true
      let cursor = 0
      for (const range of ranges) {
        while (cursor < range.start) {
          output.push(segInfos[cursor].cell)
          if (cursor < segGaps.length && segGaps[cursor]) output.push(segGaps[cursor])
          cursor++
        }
        repeatCount++
        output.push(buildRepeatNode(node.id, repeatCount, segInfos, segGaps, range))
        if (range.end < segInfos.length && segGaps[range.end - 1]) {
          output.push(segGaps[range.end - 1])
        }
        cursor = range.end
      }
      while (cursor < segInfos.length) {
        output.push(segInfos[cursor].cell)
        if (cursor < segGaps.length && segGaps[cursor]) output.push(segGaps[cursor])
        cursor++
      }
    }

    segInfos = []
    segGaps = []
    if (pendingGap) {
      output.push(pendingGap)
      pendingGap = null
    }
  }

  for (const child of ordered) {
    if (child.kind === 'gap' && child.orientation === 'horizontal') {
      if (segInfos.length > 0 && !pendingGap) {
        pendingGap = child
      } else {
        flushSegment()
        output.push(child)
      }
      continue
    }

    const info = child.kind === 'cell' ? summarizeCell(child) : null
    if (!info) {
      flushSegment()
      output.push(child)
      continue
    }

    if (segInfos.length > 0) {
      segGaps.push(pendingGap)
      pendingGap = null
    }
    segInfos.push(info)
  }
  flushSegment()

  if (!anyChanged) return node.with({ children: recurred })
  return node.with({ children: output.sort(Box.readingOrder) })
}

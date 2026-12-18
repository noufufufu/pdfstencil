import { Box } from './Box.js'
import { PT, RATIO } from './tolerances.js'
import { groupByAnchor, splitRuns } from './rhythm.js'

const alignmentLabels = {
  left: 'Text（左寄せ）',
  right: 'Text（右寄せ）',
  center: 'Text（中央寄せ）',
}

/** 2 行の間に水平罫線・太線や矩形の境界が挟まっているか */
function crossesSeparator(previous, box, separators, containers) {
  const left = Math.min(previous.left, box.left)
  const right = Math.max(previous.right, box.right)
  const blockedByLine = separators.some(sep =>
    sep.left < right && sep.right > left &&
    sep.top <= box.top + PT.CONTACT && sep.bottom >= previous.bottom - PT.CONTACT &&
    sep.centerY > previous.top && sep.centerY < box.bottom &&
    sep.top >= previous.top && sep.bottom <= box.bottom)
  if (blockedByLine) return true
  return containers.some(rect => rect.contains(previous) !== rect.contains(box))
}

function runsOnBaseline(group, side, separators, containers) {
  const ordered = group.toSorted(Box.readingOrder)
  const runs = splitRuns(ordered, {
    gapBetween: (prev, next) => prev.verticalGapTo(next),
    canJoin: (run, _runGaps, box, gap) => {
      const previous = run.at(-1)
      const height = box.height
      const pairHeight = Math.min(previous.height, height)
      if (gap < -pairHeight * RATIO.TEXT_OVERLAP || gap > pairHeight) return false

      let minHeight = height
      let maxHeight = height
      let minEdge = box.anchor(side)
      let maxEdge = minEdge
      for (const item of run) {
        if (item.height < minHeight) minHeight = item.height
        if (item.height > maxHeight) maxHeight = item.height
        const edge = item.anchor(side)
        if (edge < minEdge) minEdge = edge
        if (edge > maxEdge) maxEdge = edge
      }
      if (maxHeight - minHeight > maxHeight * RATIO.TEXT_HEIGHT_DIFF) return false
      if (maxEdge - minEdge > minHeight * RATIO.TEXT_BASELINE) return false

      return !crossesSeparator(previous, box, separators, containers)
    },
    minLength: 2,
  })
  return runs.map(({ items }) => ({
    children: items,
    minHeight: Math.min(...items.map(item => item.height)),
  }))
}

/**
 * 揃え軸（左/右/中央）に沿った縦の連続文字列をテキストブロック（text）化する。
 * 空間概念 rhythm.js の groupByAnchor / splitRuns にテキストの em 基準を適用するルール。
 */
export function groupTextBlocks(strings, separators = [], containers = []) {
  const blocks = []
  const grouped = new Set()
  for (const side of ['left', 'right', 'center']) {
    const candidates = strings.filter(box => !grouped.has(box) && box.top < box.bottom && box.left < box.right)
    const anchorGroups = groupByAnchor(candidates, {
      anchorOf: box => box.anchor(side),
      toleranceOf: box => box.height * RATIO.TEXT_BASELINE,
    })
    for (const group of anchorGroups) {
      if (group.length < 2) continue
      for (const { children, minHeight } of runsOnBaseline(group, side, separators, containers)) {
        const first = children[0]
        const { left, right } = Box.unionBounds(children)
        for (const box of children) grouped.add(box)
        const textId = 'text/' + first.id
        const lines = children.map((box, index) => new Box({
          id: `${textId}/line/${index + 1}`,
          kind: 'line',
          label: `line#${index + 1}`,
          left: box.left,
          top: box.top,
          right: box.right,
          bottom: box.bottom,
          children: [box],
        }))
        blocks.push(new Box({
          id: textId,
          kind: 'text',
          label: alignmentLabels[side],
          children: lines,
          emHeight: minHeight,
          left,
          top: first.top,
          right,
          bottom: children.at(-1).bottom,
        }))
      }
    }
  }
  return blocks.length ? [...strings.filter(box => !grouped.has(box)), ...blocks] : strings
}

/** セルが単一テキスト行または既存 text ブロックのみで構成されている場合、その行情報を抽出する */
function extractCellTextInfo(cell) {
  if (cell.kind !== 'cell' || cell.border || cell.hasStyleAttributes) return null
  const children = (cell.children ?? []).filter(c => !c.isUnpainted)
  if (children.length !== 1) return null
  const only = children[0]

  if (only.kind === 'string' && only.left < only.right && only.top < only.bottom) {
    return {
      cell,
      lines: [only],
      em: only.em || only.height,
      inkLeft: only.left,
      inkRight: only.right,
      top: only.top,
      bottom: only.bottom,
    }
  }

  if (only.kind === 'text') {
    const rawLines = (only.children ?? []).flatMap(line =>
      line.kind === 'line' ? (line.children ?? []) : [line],
    ).filter(c => c.kind === 'string')
    if (!rawLines.length) return null
    return {
      cell,
      lines: rawLines,
      em: only.emHeight || rawLines[0].em || rawLines[0].height,
      inkLeft: only.left,
      inkRight: only.right,
      top: only.top,
      bottom: only.bottom,
    }
  }

  return null
}

function buildMergedParagraphCell(parentId, runIndex, runInfos) {
  const allStrings = runInfos.flatMap(info => info.lines)
  const first = allStrings[0]
  const last = allStrings.at(-1)
  const { left, right } = Box.unionBounds(allStrings)
  const minEm = Math.min(...runInfos.map(info => info.em))
  const textId = `${parentId}/ptext/${runIndex}`
  const lines = allStrings.map((box, idx) => new Box({
    id: `${textId}/line/${idx + 1}`,
    kind: 'line',
    label: `line#${idx + 1}`,
    left: box.left,
    top: box.top,
    right: box.right,
    bottom: box.bottom,
    children: [box],
  }))
  const textBox = new Box({
    id: textId,
    kind: 'text',
    label: 'Text（段落）',
    children: lines,
    emHeight: minEm,
    left,
    top: first.top,
    right,
    bottom: last.bottom,
  })
  const firstCell = runInfos[0].cell
  const lastCell = runInfos.at(-1).cell
  return new Box({
    id: firstCell.id,
    kind: 'cell',
    label: firstCell.label,
    left: Math.min(firstCell.left, lastCell.left),
    top: Math.min(firstCell.top, first.top),
    right: Math.max(firstCell.right, lastCell.right),
    bottom: Math.max(lastCell.bottom, last.bottom),
    children: [textBox],
  })
}

/**
 * 分割・Table 結晶化後の確定コンテナ（VBox）内で、
 * 空間概念 rhythm.js の splitRuns を用いて連続テキスト行を段落（text）へ統合する。
 */
export function mergeTextParagraphs(node) {
  if (!node?.children?.length) return node
  if (node.kind === 'text' || node.kind === 'path' || node.kind === 'thick-line') return node

  const recurred = node.children.map(mergeTextParagraphs)
  if (!node.isVBox) return node.with({ children: recurred })

  const ordered = recurred.toSorted(Box.readingOrder)
  const output = []
  let segInfos = []
  let segGaps = []
  let pendingGap = null
  let mergedCount = 0
  let anyChanged = false

  function flushSegment() {
    if (!segInfos.length) {
      if (pendingGap) {
        output.push(pendingGap)
        pendingGap = null
      }
      return
    }
    const runs = splitRuns(segInfos, {
      gapBetween: (prev, next, idx) => {
        const gNode = segGaps[idx - 1]
        return gNode ? gNode.height : Math.max(0, next.top - prev.bottom)
      },
      canJoin: (run, runGaps, next, vGap) => {
        const prev = run.at(-1)
        const minEm = Math.min(prev.em, next.em)
        const maxEm = Math.max(...run.map(r => r.em), next.em)
        const minRunEm = Math.min(...run.map(r => r.em), next.em)

        const gapWithinLimit = vGap <= minEm * 1.5
        const heightSimilar = maxEm - minRunEm <= maxEm * 0.3
        const horizontallyOverlaps = Math.min(prev.inkRight, next.inkRight) > Math.max(prev.inkLeft, next.inkLeft)
        const prevGap = runGaps.length ? runGaps.at(-1) : null
        const rhythmConsistent = prevGap === null || vGap <= Math.max(prevGap * 1.8, minEm * 0.8)
        return gapWithinLimit && heightSimilar && horizontallyOverlaps && rhythmConsistent
      },
      minLength: 1,
    })

    for (let r = 0; r < runs.length; r++) {
      const run = runs[r]
      if (r > 0) {
        const boundaryGap = segGaps[run.start - 1]
        if (boundaryGap) output.push(boundaryGap)
      }
      if (run.items.length === 1) {
        output.push(run.items[0].cell)
      } else {
        mergedCount++
        output.push(buildMergedParagraphCell(node.id, mergedCount, run.items))
        anyChanged = true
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

    const info = extractCellTextInfo(child)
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
  let cellNum = 0
  const renumbered = output.map(child =>
    child.kind === 'cell' ? child.with({ id: node.id + '/cell/' + (++cellNum), label: 'cell#' + cellNum }) : child)
  return node.with({ children: renumbered.sort(Box.readingOrder) })
}

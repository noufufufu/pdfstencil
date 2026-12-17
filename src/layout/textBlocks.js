import { Box } from './Box.js'
import { PT, RATIO } from './tolerances.js'

const alignmentLabels = {
  left: 'Text（左寄せ）',
  right: 'Text（右寄せ）',
  center: 'Text（中央寄せ）',
}

/** 同じ揃え軸（左端 / 右端 / 中央）に乗る文字列群を粗くグルーピングする */
function baselineGroups(strings, side) {
  const groups = []
  let reach = -Infinity
  for (const box of strings.toSorted((a, b) => a.anchor(side) - b.anchor(side))) {
    const edge = box.anchor(side)
    if (edge > reach) groups.push([])
    groups.at(-1).push(box)
    reach = Math.max(reach, edge + box.height * RATIO.TEXT_BASELINE)
  }
  return groups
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

/** 縦に連続するテキストブロック候補（高さ・揃え軸のばらつきを保持） */
class BaselineRun {
  constructor(side) {
    this.side = side
    this.children = []
    this.minHeight = Infinity
    this.maxHeight = 0
    this.minEdge = Infinity
    this.maxEdge = -Infinity
  }

  get last() {
    return this.children.at(-1)
  }

  canAppend(box, separators, containers) {
    const previous = this.last
    if (!previous) return true

    const height = box.height
    const edge = box.anchor(this.side)
    const gap = previous.verticalGapTo(box)
    const pairHeight = Math.min(previous.height, height)
    if (gap < -pairHeight * RATIO.TEXT_OVERLAP || gap > pairHeight) return false

    const shortest = Math.min(this.minHeight, height)
    const tallest = Math.max(this.maxHeight, height)
    if (tallest - shortest > tallest * RATIO.TEXT_HEIGHT_DIFF) return false

    const edgeSpread = Math.max(this.maxEdge, edge) - Math.min(this.minEdge, edge)
    if (edgeSpread > shortest * RATIO.TEXT_BASELINE) return false

    return !crossesSeparator(previous, box, separators, containers)
  }

  append(box) {
    const height = box.height
    const edge = box.anchor(this.side)
    this.children.push(box)
    this.minHeight = Math.min(this.minHeight, height)
    this.maxHeight = Math.max(this.maxHeight, height)
    this.minEdge = Math.min(this.minEdge, edge)
    this.maxEdge = Math.max(this.maxEdge, edge)
  }
}

function runsOnBaseline(group, side, separators, containers) {
  const runs = []
  let current = new BaselineRun(side)
  for (const box of group.toSorted(Box.readingOrder)) {
    if (!current.canAppend(box, separators, containers)) {
      if (current.children.length > 1) runs.push(current)
      current = new BaselineRun(side)
    }
    current.append(box)
  }
  if (current.children.length > 1) runs.push(current)
  return runs
}

export function groupTextBlocks(strings, separators = [], containers = []) {
  const blocks = []
  const grouped = new Set()
  for (const side of ['left', 'right', 'center']) {
    const candidates = strings.filter(box => !grouped.has(box) && box.top < box.bottom && box.left < box.right)
    for (const group of baselineGroups(candidates, side)) {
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
 * 空白行 BB（gap）の高さリズムとセル内壁（貫通余白）を手がかりに
 * ぶったぎられた連続テキスト行を 1 つの段落（text）へ統合する。
 */
export function mergeTextParagraphs(node) {
  if (!node?.children?.length) return node
  if (node.kind === 'text' || node.kind === 'path' || node.kind === 'thick-line') return node

  const recurred = node.children.map(mergeTextParagraphs)
  if (!node.isVBox) return node.with({ children: recurred })

  const ordered = recurred.toSorted(Box.readingOrder)
  const output = []
  let run = []
  let runGaps = []
  let pendingGap = null
  let mergedCount = 0
  let anyChanged = false

  function flushRun() {
    if (!run.length) return
    if (run.length === 1) {
      output.push(run[0].cell)
    } else {
      mergedCount++
      output.push(buildMergedParagraphCell(node.id, mergedCount, run))
      anyChanged = true
    }
    run = []
    runGaps = []
    if (pendingGap) {
      output.push(pendingGap)
      pendingGap = null
    }
  }

  for (const child of ordered) {
    if (child.kind === 'gap' && child.orientation === 'horizontal') {
      if (run.length > 0 && !pendingGap) {
        pendingGap = child
      } else {
        flushRun()
        output.push(child)
      }
      continue
    }

    const info = extractCellTextInfo(child)
    if (!info) {
      flushRun()
      output.push(child)
      continue
    }

    if (!run.length) {
      run.push(info)
      continue
    }

    const prev = run.at(-1)
    const vGap = pendingGap ? pendingGap.height : Math.max(0, info.top - prev.bottom)
    const minEm = Math.min(prev.em, info.em)
    const maxEm = Math.max(...run.map(r => r.em), info.em)
    const minRunEm = Math.min(...run.map(r => r.em), info.em)

    const gapWithinLimit = vGap <= minEm * 1.5
    const heightSimilar = maxEm - minRunEm <= maxEm * 0.3
    const horizontallyOverlaps = Math.min(prev.inkRight, info.inkRight) > Math.max(prev.inkLeft, info.inkLeft)
    // すでに 2 行以上ある場合、急に大きな空白行（空行・セクション区切り）が来たら段落を切る
    const prevGap = runGaps.length ? runGaps.at(-1) : null
    const rhythmConsistent = prevGap === null || vGap <= Math.max(prevGap * 1.8, minEm * 0.8)

    if (gapWithinLimit && heightSimilar && horizontallyOverlaps && rhythmConsistent) {
      run.push(info)
      runGaps.push(vGap)
      pendingGap = null
    } else {
      flushRun()
      run.push(info)
    }
  }
  flushRun()

  if (!anyChanged) return node.with({ children: recurred })
  let cellNum = 0
  const renumbered = output.map(child =>
    child.kind === 'cell' ? child.with({ id: node.id + '/cell/' + (++cellNum), label: 'cell#' + cellNum }) : child)
  return node.with({ children: renumbered.sort(Box.readingOrder) })
}

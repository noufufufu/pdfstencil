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

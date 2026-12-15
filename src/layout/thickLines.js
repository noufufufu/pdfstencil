import { Box } from './Box.js'
import { AXES, HORIZONTAL, intervalsTouch, near } from './axis.js'
import { PT, RATIO } from './tolerances.js'

function isSlender(box) {
  const length = Math.max(box.width, box.height)
  return length > 0 && length >= RATIO.THICK_LINE_ASPECT * box.thickness
}

export function isSlenderPath(box) {
  return box.kind === 'path' && box.children?.length === 1 && isSlender(box)
}

const lineTolerance = (a, b) => Math.max(PT.CONTACT, RATIO.EDGE * Math.max(a.thickness, b.thickness))

/** a と aligned / sameThickLine になり得る相手の lineTolerance 上限 */
function maxPossibleTolerance(thickness) {
  const maxOtherThickness = Math.max(thickness / (1 - RATIO.EDGE), thickness + PT.CONTACT)
  return Math.max(PT.CONTACT, RATIO.EDGE * maxOtherThickness) + 1e-6
}

function alignedTwoEdges(a, b, edge1, edge2) {
  const tolerance = lineTolerance(a, b)
  return near(a[edge1], b[edge1], tolerance) && near(a[edge2], b[edge2], tolerance)
}

function sameThickLine(a, b) {
  if (a.isHorizontal !== b.isHorizontal) return false
  const tolerance = lineTolerance(a, b)
  return (
    near(a.left, b.left, tolerance) &&
    near(a.top, b.top, tolerance) &&
    near(a.right, b.right, tolerance) &&
    near(a.bottom, b.bottom, tolerance)
  )
}

function lowerBoundProp(arr, value, prop) {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arr[mid][prop] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function lowerBoundValue(arr, value) {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arr[mid].crossCenter < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function registerLine(children, parentByChild) {
  if (children.length < 2) return
  const first = children[0]
  const bounds = Box.unionBounds(children)
  const parent = new Box({
    id: 'thick-line/' + first.id,
    kind: 'thick-line',
    label: '太線',
    ...bounds,
    children,
  })
  if (isSlender(parent)) children.forEach(box => parentByChild.set(box, parent))
}

function replaceLines(nodes, parentByChild) {
  return nodes.flatMap(box => {
    const parent = parentByChild.get(box)
    if (!parent) return [box]
    return parent.children[0] === box ? [parent] : []
  })
}

/** 隙間なく密着して重なった細い帯同士を 1 本の太線にまとめる */
function stackBands(nodes) {
  const lines = nodes.filter(box => box.isThickLine)
  if (lines.length < 2) return nodes
  const parentByBand = new Map()
  const visited = new Set()
  for (const axis of AXES) {
    const isHorizontal = axis === HORIZONTAL
    const crossStart = axis.crossStart
    const crossEnd = axis.crossEnd
    const [end0, end1] = axis.ends
    const ordered = lines
      .filter(box => box.isHorizontal === isHorizontal)
      .sort((a, b) => a[crossStart] - b[crossStart])
    for (const first of ordered) {
      if (visited.has(first)) continue
      const children = []
      let current = first
      while (current) {
        visited.add(current)
        children.push(current)
        const end = current[crossEnd]
        const startIdx = lowerBoundProp(ordered, end - PT.CONTACT, crossStart)
        let next = null
        for (let i = startIdx; i < ordered.length; i++) {
          const box = ordered[i]
          if (box[crossStart] > end + PT.CONTACT) break
          if (visited.has(box) || box[crossEnd] <= end) continue
          let allAligned = true
          for (let c = 0; c < children.length; c++) {
            if (!alignedTwoEdges(children[c], box, end0, end1)) {
              allAligned = false
              break
            }
          }
          if (allAligned) {
            next = box
            break
          }
        }
        current = next
      }
      registerLine(children, parentByBand)
    }
  }
  return parentByBand.size ? replaceLines(nodes, parentByBand) : nodes
}

/** 同一軸上で隣接・連続する太線セグメントを 1 本に繋ぐ */
function joinLineSegments(nodes) {
  const lines = nodes.filter(box => box.isThickLine)
  if (lines.length < 2) return nodes
  const parentByChild = new Map()
  const visited = new Set()
  for (const axis of AXES) {
    const isHorizontal = axis === HORIZONTAL
    const startProp = axis.start
    const endProp = axis.end
    const crossStart = axis.crossStart
    const crossEnd = axis.crossEnd
    const ordered = lines
      .filter(box => box.isHorizontal === isHorizontal)
      .sort((a, b) => a[startProp] - b[startProp])
    if (ordered.length < 2) continue

    // crossCenter でソートした補助配列を作り、aligned 候補を O(log N + k) で絞り込む
    const meta = ordered.map((box, orderIdx) => ({
      box,
      orderIdx,
      start: box[startProp],
      end: box[endProp],
      crossCenter: (box[crossStart] + box[crossEnd]) / 2,
      thickness: box.thickness,
    }))
    const byCross = meta.toSorted((a, b) => a.crossCenter - b.crossCenter)

    const alignedMeta = (a, b) => {
      const tolerance = Math.max(PT.CONTACT, RATIO.EDGE * Math.max(a.thickness, b.thickness))
      return near(a.crossCenter, b.crossCenter, tolerance) && near(a.thickness, b.thickness, tolerance)
    }
    const touchesAlongMeta = (a, b) => {
      const tolerance = Math.max(PT.CONTACT, RATIO.EDGE * Math.max(a.thickness, b.thickness))
      return intervalsTouch(a.start, a.end, b.start, b.end, tolerance)
    }

    for (let i = 0; i < meta.length; i++) {
      const first = meta[i]
      if (visited.has(first.box)) continue
      visited.add(first.box)

      // first と aligned になり得る未訪問候補だけを crossCenter 帯から抽出（orderIdx 昇順を維持）
      const maxTol = maxPossibleTolerance(first.thickness)
      const lo = lowerBoundValue(byCross, first.crossCenter - maxTol)
      const hiVal = first.crossCenter + maxTol
      const candidates = []
      for (let j = lo; j < byCross.length; j++) {
        const cand = byCross[j]
        if (cand.crossCenter > hiVal) break
        if (visited.has(cand.box)) continue
        if (alignedMeta(first, cand)) candidates.push(cand)
      }
      if (!candidates.length) continue
      candidates.sort((a, b) => a.orderIdx - b.orderIdx)

      const children = [first]
      // A newly connected segment may bridge a gap to an earlier candidate.
      while (candidates.length) {
        let foundIdx = -1
        for (let j = 0; j < candidates.length; j++) {
          const cand = candidates[j]
          let touches = false
          for (let c = 0; c < children.length; c++) {
            if (touchesAlongMeta(children[c], cand)) {
              touches = true
              break
            }
          }
          if (!touches) continue
          let allAligned = true
          for (let c = 1; c < children.length; c++) {
            if (!alignedMeta(children[c], cand)) {
              allAligned = false
              break
            }
          }
          if (allAligned) {
            foundIdx = j
            break
          }
        }
        if (foundIdx < 0) break
        const next = candidates[foundIdx]
        candidates.splice(foundIdx, 1)
        children.push(next)
        visited.add(next.box)
      }
      if (children.length >= 2) {
        children.sort((a, b) => a.start - b.start)
        registerLine(children.map(c => c.box), parentByChild)
      }
    }
  }
  return parentByChild.size ? replaceLines(nodes, parentByChild) : nodes
}

function findDuplicateThickLines(lines) {
  const duplicates = new Set()
  if (lines.length < 2) return duplicates
  // 水平・垂直に分けて保持し、crossCenter での早期スキップを行う
  const retainedH = []
  const retainedV = []
  for (const line of lines) {
    const retained = line.isHorizontal ? retainedH : retainedV
    const tolMax = maxPossibleTolerance(line.thickness)
    const cx = line.isHorizontal ? (line.top + line.bottom) / 2 : (line.left + line.right) / 2
    let dup = false
    for (let i = 0; i < retained.length; i++) {
      const entry = retained[i]
      if (Math.abs(entry.cx - cx) > tolMax) continue
      if (sameThickLine(entry.box, line)) {
        dup = true
        break
      }
    }
    if (dup) duplicates.add(line)
    else retained.push({ box: line, cx })
  }
  return duplicates
}

function deduplicateThickLines(nodes) {
  const lines = nodes
    .filter(box => box.isThickLine)
    .sort((a, b) => b.area - a.area || Math.max(b.width, b.height) - Math.max(a.width, a.height))
  if (lines.length < 2) return nodes
  const duplicates = findDuplicateThickLines(lines)
  return duplicates.size ? nodes.filter(box => !duplicates.has(box)) : nodes
}

/** 既存の太線群に対して重複除去・密着帯統合・連続セグメント連結を再適用する */
export function mergeThickLines(nodes) {
  return joinLineSegments(stackBands(deduplicateThickLines(nodes)))
}

export function classifyThickLines(nodes) {
  const candidates = new Set(nodes.filter(box =>
    (box.kind === 'rect' && isSlender(box)) || isSlenderPath(box)))
  if (!candidates.size) return nodes

  const boxes = []
  function collect(box) {
    boxes.push(box)
    if (box.kind === 'path') return
    for (const child of box.children ?? []) collect(child)
  }
  nodes.forEach(collect)

  // 水平細線は Y 帯、垂直細線は X 帯で二分探索して包含チェックを高速化
  const boxesByTop = boxes.toSorted((a, b) => a.top - b.top)
  const boxesByLeft = boxes.toSorted((a, b) => a.left - b.left)

  const lines = []
  for (const rect of candidates) {
    let hasInner = false
    if (rect.isHorizontal) {
      const start = lowerBoundProp(boxesByTop, rect.top, 'top')
      for (let i = start; i < boxesByTop.length; i++) {
        const box = boxesByTop[i]
        if (box.top > rect.bottom) break
        if (box.bottom > rect.bottom || box.left < rect.left || box.right > rect.right) continue
        if (!box.contains(rect) && box.overlaps(rect) && !(candidates.has(box) && sameThickLine(rect, box))) {
          hasInner = true
          break
        }
      }
    } else {
      const start = lowerBoundProp(boxesByLeft, rect.left, 'left')
      for (let i = start; i < boxesByLeft.length; i++) {
        const box = boxesByLeft[i]
        if (box.left > rect.right) break
        if (box.right > rect.right || box.top < rect.top || box.bottom > rect.bottom) continue
        if (!box.contains(rect) && box.overlaps(rect) && !(candidates.has(box) && sameThickLine(rect, box))) {
          hasInner = true
          break
        }
      }
    }
    if (!hasInner) lines.push(rect)
  }

  lines.sort((a, b) => b.area - a.area)
  const duplicates = findDuplicateThickLines(lines)
  const thickLines = new Set()
  for (const line of lines) {
    if (!duplicates.has(line)) thickLines.add(line)
  }
  const labeled = nodes.filter(box => !duplicates.has(box))
    .map(box => thickLines.has(box)
      ? box.with({ kind: box.kind === 'path' ? 'thick-line' : box.kind, label: '太線' })
      : box)
  return joinLineSegments(stackBands(labeled))
}

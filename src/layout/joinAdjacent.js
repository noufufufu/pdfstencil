import { Box } from './Box.js'
import { near } from './axis.js'
import { PT, RATIO } from './tolerances.js'
import { measureTargetLimits } from './whitespace.js'

const characters = new Intl.Segmenter()

function firstCandidate(indices, boxes, x, edge = 'left') {
  let start = 0, end = indices.length
  while (start < end) {
    const mid = Math.floor((start + end) / 2)
    if (boxes[indices[mid]][edge] < x) start = mid + 1
    else end = mid
  }
  return start
}

const MAX_BASELINE_PATH_HEIGHT = 36

function joinPathsOnBottom(boxes, byLeft, connect, separators, containers, baseHeights) {
  const byRight = byLeft.toSorted((a, b) => boxes[a].right - boxes[b].right)

  // Evaluate each pair from its taller path, bounded by its original single-glyph height so it cannot snowball vertically.
  function connectNearby(index, candidates, edge, anchor) {
    const a = boxes[index]
    const baseH = baseHeights.get(a) ?? a.height
    if (baseH > MAX_BASELINE_PATH_HEIGHT) return
    const height = a.height
    const tolerance = baseH * RATIO.PATH_BASELINE
    const maxSpan = baseH * (1 + RATIO.EDGE)
    const maxGap = Math.min(baseH, height)
    const start = firstCandidate(candidates, boxes, anchor - maxGap, edge)
    for (let j = start; j < candidates.length; j++) {
      const candidate = candidates[j]
      const b = boxes[candidate]
      if (b[edge] > anchor + maxGap) break
      if (b.height > height || !near(a.bottom, b.bottom, tolerance)) continue
      // 文字列の横連結で縦幅が雪だるま式に膨張するのを防ぐ
      const unionHeight = Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top)
      if (unionHeight > maxSpan) continue
      // すでに横長に結合された小サイズ行を背の高い図形・見出しへ吸い込まない
      if (b.width > b.height * 2 && b.height < baseH * 0.5) continue
      const left = edge === 'left' ? a : b
      const right = edge === 'left' ? b : a
      if (left.left < right.left && left.right < right.right &&
          !crossesVerticalSeparator(left, right, separators, containers)) {
        connect(index, candidate)
      }
    }
  }
  for (const index of byLeft) {
    connectNearby(index, byLeft, 'left', boxes[index].right)
    connectNearby(index, byRight, 'right', boxes[index].left)
  }
}

function mergeGroup(group, baseHeights) {
  group.sort(Box.byLeft)
  const first = group[0]
  const id = first.id.startsWith('joined/') ? first.id : 'joined/' + first.id
  const bounds = Box.unionBounds(group)
  const em = Math.min(...group.map(box => box.em))
  if (first.kind === 'path') {
    const merged = new Box({
      id,
      kind: 'path',
      label: first.label,
      ...bounds,
      emHeight: em,
      children: group.flatMap(box => box.children ?? []),
    })
    if (baseHeights) {
      baseHeights.set(merged, Math.max(...group.map(box => baseHeights.get(box) ?? box.height)))
    }
    return merged
  }
  return first.with({ id, ...bounds, label: group.map(box => box.label).join(''), lineHeight: em })
}

function mergeConnected(boxes, link, baseHeights) {
  const parents = boxes.map((_, index) => index)
  function root(index) {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]]
      index = parents[index]
    }
    return index
  }
  function connect(index, candidate) {
    parents[root(candidate)] = root(index)
  }
  link(connect)

  const groups = new Map()
  boxes.forEach((box, index) => {
    const key = root(index)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(box)
  })
  return Array.from(groups.values(), group => group.length === 1 ? group[0] : mergeGroup(group, baseHeights))
}

/** 2 つの要素の間に垂直罫線・太線や矩形の境界が挟まっているか */
function crossesVerticalSeparator(a, b, separators, containers) {
  if (separators.length) {
    const top = Math.min(a.top, b.top)
    const bottom = Math.max(a.bottom, b.bottom)
    const blockedByLine = separators.some(sep =>
      sep.top < bottom && sep.bottom > top &&
      sep.left <= b.left + PT.CONTACT && sep.right >= a.right - PT.CONTACT &&
      sep.centerX > a.left && sep.centerX < b.right &&
      sep.left >= a.left && sep.right <= b.right)
    if (blockedByLine) return true
  }
  if (containers.length) {
    if (containers.some(rect => rect.contains(a) !== rect.contains(b))) return true
  }
  return false
}

function linkAdjacent(boxes, connect, separators, containers, baseHeights) {
  const indices = Array.from(boxes.keys()).filter(index => boxes[index].height > 0)
  const byLeft = indices.toSorted((a, b) => boxes[a].left - boxes[b].left)
  for (const index of byLeft) {
    const a = boxes[index]
    const maxGap = a.em * RATIO.EDGE
    const start = firstCandidate(byLeft, boxes, a.right - maxGap)
    for (let j = start; j < byLeft.length; j++) {
      const candidate = byLeft[j]
      const b = boxes[candidate]
      if (b.left > a.right + maxGap) break
      if (b.left <= a.left || b.right <= a.right) continue
      const tolerance = Math.min(a.em, b.em) * RATIO.EDGE
      if (near(a.right, b.left, tolerance) &&
          near(a.top, b.top, tolerance) &&
          near(a.bottom, b.bottom, tolerance) &&
          near(a.height, b.height, tolerance) &&
          !crossesVerticalSeparator(a, b, separators, containers)) {
        connect(index, candidate)
      }
    }
  }
  if (boxes[0].kind === 'path') joinPathsOnBottom(boxes, byLeft, connect, separators, containers, baseHeights)
}

/** 水平に隣接する文字列やパスを 1 つの Box に結合する */
export function joinAdjacent(boxes, separators = [], containers = []) {
  const baseHeights = new WeakMap()
  // A merged box can be close enough to a new neighbor on the next pass.
  while (boxes.length > 1) {
    const next = mergeConnected(boxes, connect => linkAdjacent(boxes, connect, separators, containers, baseHeights), baseHeights)
    if (next.length === boxes.length) break
    boxes = next
  }
  return boxes
}

function blocksGap(box, left, right, top, bottom) {
  if (box.right <= left.right || box.left >= right.left || box.bottom <= top || box.top >= bottom) return false
  // A frame around both strings can contain their whitespace.
  if (box.left > left.left || box.right < right.right || box.top > top || box.bottom < bottom) return true
  return box.children?.some(child => blocksGap(child, left, right, top, bottom)) ?? false
}

function isSingleGrapheme(label) {
  if (!label) return false
  if (label.length === 1) return true
  return characters.segment(label).containing(0)?.segment === label
}

/** 均等割付などで 1 文字ずつ離れた同一フォント文字列を、間に障害物がなければ結合する */
export function joinSinglesAcrossWhitespace(strings, page) {
  const singles = strings.flatMap((box, index) =>
    box.fontKey && isSingleGrapheme(box.label) ? [index] : [])
  if (singles.length < 2) return strings
  const singleSet = new Set(singles.map(index => strings[index]))
  const limits = measureTargetLimits(page, box => singleSet.has(box), { rightOnly: true })
  const byLeft = Map.groupBy(singles, index => strings[index].left)
  return mergeConnected(strings, connect => {
    for (const i of singles) {
      const left = strings[i]
      const rightLimit = limits.get(left).right
      if (rightLimit <= left.right) continue
      for (const j of byLeft.get(rightLimit) ?? []) {
        const right = strings[j]
        if (left.fontKey !== right.fontKey || left.bottom <= right.top || right.bottom <= left.top) continue
        const tolerance = RATIO.EDGE * Math.min(left.em, right.em)
        if (!near(left.bottom, right.bottom, tolerance)) continue
        const outerTop = Math.min(left.top, right.top), outerBottom = Math.max(left.bottom, right.bottom)
        if (!page.children.some(box => blocksGap(box, left, right, outerTop, outerBottom))) connect(i, j)
      }
    }
  })
}

import { Box } from './Box.js'

const hasLeftWhitespace = box => box.kind === 'string' || box.kind === 'path' || box.kind === 'text'

export const isWhitespaceContainer = box => box.isWhitespaceContainer

function minWidth(box) {
  if (box.kind === 'path') return 2 * box.height
  return hasLeftWhitespace(box) ? 2 * box.em : 0
}

function limitRightWhitespace(source, other, limits) {
  if (other.right > source.right && other.left < limits.right) {
    const boundary = other.contains(source) ? other.right : Math.max(source.right, other.left)
    limits.right = Math.min(limits.right, boundary)
  }
}

function limitWhitespace(source, other, limits) {
  const surroundsSource = other.contains(source)
  if (other.right > source.right && other.left < limits.right) {
    const boundary = surroundsSource ? other.right : Math.max(source.right, other.left)
    limits.right = Math.min(limits.right, boundary)
  }
  if (hasLeftWhitespace(source) && other.left < source.left && other.right > limits.left) {
    const boundary = surroundsSource ? other.left : Math.min(source.left, other.right)
    limits.left = Math.max(limits.left, boundary)
  }
}

function compactActive(active, top) {
  let w = 0
  for (let i = 0; i < active.length; i++) {
    if (active[i].bottom > top) active[w++] = active[i]
  }
  active.length = w
}

function compactActiveEntries(active, top) {
  let w = 0
  for (let i = 0; i < active.length; i++) {
    if (active[i].box.bottom > top) active[w++] = active[i]
  }
  active.length = w
}

/**
 * ページ内の全ノードとの干渉を考慮しつつ、predicate を満たすターゲットノードだけの
 * 左右余白境界（limits）を計算する。非ターゲット同士の比較を省くため O(N log N + N * T_active) で動作する。
 */
export function measureTargetLimits(page, isTarget, { rightOnly = false } = {}) {
  const boxes = []
  const limits = new Map()
  function collect(node, container) {
    boxes.push(node)
    if (isTarget(node)) {
      limits.set(node, { left: container.left, right: container.right })
    }
    if (node.kind === 'text' || node.kind === 'thick-line') return
    const childContainer = node.isWhitespaceContainer ? node : container
    for (const child of node.children ?? []) collect(child, childContainer)
  }
  for (const node of page.children) collect(node, page)
  if (!limits.size) return limits

  boxes.sort((a, b) => a.top - b.top)
  const apply = rightOnly ? limitRightWhitespace : limitWhitespace
  const activeAll = []
  const activeTargets = []

  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i]
    const boxTop = box.top
    const boxBottom = box.bottom
    compactActive(activeAll, boxTop)
    compactActiveEntries(activeTargets, boxTop)

    const boxLimits = limits.get(box)
    if (boxLimits) {
      for (let j = 0; j < activeAll.length; j++) {
        const other = activeAll[j]
        if (boxBottom <= other.top) continue
        apply(box, other, boxLimits)
      }
      for (let j = 0; j < activeTargets.length; j++) {
        const entry = activeTargets[j]
        if (boxBottom <= entry.box.top) continue
        apply(entry.box, box, entry.limits)
      }
      activeTargets.push({ box, limits: boxLimits })
    } else if (activeTargets.length) {
      for (let j = 0; j < activeTargets.length; j++) {
        const entry = activeTargets[j]
        if (boxBottom <= entry.box.top) continue
        apply(entry.box, box, entry.limits)
      }
    }
    activeAll.push(box)
  }
  return limits
}

function limitLeftWhitespace(source, left, whitespaces, minimum) {
  const { top, bottom, left: right } = source
  for (const other of whitespaces) {
    if (other.top >= bottom || other.bottom <= top || other.left >= right || other.right <= left) continue
    const canFitInside = other.right >= right && other.top <= top && other.bottom >= bottom
    const boundary = canFitInside ? other.left : Math.min(right, other.right)
    left = Math.max(left, boundary)
    if (right - left <= minimum) break
  }
  return left
}

export function measureWhitespace(page) {
  const boxes = []
  const limits = new Map()
  const pathByChild = new Map()
  const containers = new Map()
  function collect(node, parent, container) {
    boxes.push(node)
    limits.set(node, { left: container.left, right: container.right })
    containers.set(node, container)
    if (parent?.kind === 'path') pathByChild.set(node, parent)
    if (node.kind === 'text' || node.kind === 'thick-line') return
    const childContainer = node.isWhitespaceContainer ? node : container
    for (const child of node.children ?? []) collect(child, node, childContainer)
  }
  for (const node of page.children) collect(node, page, page)
  boxes.sort((a, b) => a.top - b.top)

  const active = []
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i]
    const boxLimits = limits.get(box)
    compactActive(active, box.top)
    for (let j = 0; j < active.length; j++) {
      const other = active[j]
      if (box.bottom <= other.top) continue
      limitWhitespace(box, other, boxLimits)
      limitWhitespace(other, box, limits.get(other))
    }
    active.push(box)
  }
  return { boxes, limits, pathByChild, containers }
}

export function whitespaceByContainer({ boxes, limits, pathByChild, containers }) {
  const whitespaces = new Map()
  const parents = new Map()
  function add(source, id, left, right, top, bottom, minimum) {
    if (right - left <= minimum || bottom <= top) return
    const key = [left, top, right, bottom].join(',')
    if (!whitespaces.has(key)) {
      const whitespace = new Box({ id, kind: 'whitespace', label: '余白', left, top, right, bottom })
      whitespaces.set(key, whitespace)
      parents.set(whitespace, containers.get(source))
    }
  }
  for (const box of boxes) {
    if (['cell', 'td', 'frame', 'hbox', 'table', 'tr'].includes(box.kind)) continue
    const { id, right, top, bottom } = box
    const path = pathByChild.get(box)
    if (path && right === path.right && top === path.top && bottom === path.bottom) continue
    add(box, 'whitespace/' + id, right, limits.get(box).right, top, bottom, minWidth(path ?? box))
  }
  for (const box of boxes) {
    if (!hasLeftWhitespace(box)) continue
    const minimum = minWidth(box)
    const leftLimit = limits.get(box).left
    if (box.left - leftLimit <= minimum) continue
    const left = limitLeftWhitespace(box, leftLimit, whitespaces.values(), minimum)
    add(box, 'whitespace/left/' + box.id, left, box.left, box.top, box.bottom, minimum)
  }
  return Map.groupBy(outermostWhitespaces([...whitespaces.values()]), box => parents.get(box))
}

function outermostWhitespaces(whitespaces) {
  // Visit containing boxes before any boxes they can contain, including shared edges.
  const ordered = whitespaces.toSorted((a, b) =>
    a.top - b.top || a.left - b.left || b.bottom - a.bottom || b.right - a.right)
  const outermost = []
  let active = []
  for (const box of ordered) {
    active = active.filter(other => other.bottom > box.top)
    if (active.some(other => other.contains(box))) continue
    active.push(box)
    outermost.push(box)
  }
  return outermost
}

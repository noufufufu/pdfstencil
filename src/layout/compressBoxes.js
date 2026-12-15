import { PT } from './tolerances.js'

function isCompressibleChild(node) {
  if (node.kind === 'hbox' || node.isVBox) return false
  if (node.kind === 'frame') return true
  if (node.kind === 'rect' && !node.isThickLine) return true
  return false
}

function extractAttributes(node) {
  const attrs = {}
  if (node.kind === 'frame' || node.border) attrs.border = true
  if (node.edges) attrs.edges = node.edges
  if (node.kind === 'rect' && !node.isThickLine) {
    attrs.fillColor = node.fillColor
    attrs.strokeColor = node.strokeColor
  } else {
    if ('fillColor' in node) attrs.fillColor = node.fillColor
    if ('strokeColor' in node) attrs.strokeColor = node.strokeColor
  }
  if (node.kind === 'hbox') attrs.layout = 'HBox'
  else if (node.layout) attrs.layout = node.layout
  return attrs
}

function mergeAttributes(parent, child) {
  const parentAttrs = extractAttributes(parent)
  const childAttrs = extractAttributes(child)
  const patch = {}
  if (parentAttrs.border || childAttrs.border) patch.border = true
  if (parentAttrs.edges || childAttrs.edges) {
    patch.edges = parentAttrs.edges ?? childAttrs.edges
  }
  if ('fillColor' in parentAttrs || 'fillColor' in childAttrs) {
    patch.fillColor = parentAttrs.fillColor ?? childAttrs.fillColor
  }
  if ('strokeColor' in parentAttrs || 'strokeColor' in childAttrs) {
    patch.strokeColor = parentAttrs.strokeColor ?? childAttrs.strokeColor
  }
  if (parentAttrs.layout || childAttrs.layout) {
    patch.layout = parentAttrs.layout ?? childAttrs.layout
  }
  if (!parent.innerBB && child.innerBB) patch.innerBB = child.innerBB
  return parent.with(patch)
}

function unwrapSingleCell(cell) {
  const child = cell.children[0]
  if (!cell.hasStyleAttributes) return child
  return mergeAttributes(child, cell).with({
    left: Math.min(cell.left, child.left),
    top: Math.min(cell.top, child.top),
    right: Math.max(cell.right, child.right),
    bottom: Math.max(cell.bottom, child.bottom),
  })
}

/** 同じ領域を包む冗長な frame/rect ラッパーや、単一子の cell を属性を引き継ぎつつ畳み込む */
export function compressBoxes(node, { unwrapCells = false } = {}) {
  if (!node.children?.length) return node

  let children = node.children.map(child => compressBoxes(child, { unwrapCells }))
  if (unwrapCells && node.kind !== 'tr') {
    children = children.map(child =>
      child.kind === 'cell' && !child.isVBox && child.children?.length === 1
        ? unwrapSingleCell(child)
        : child)
  }

  let current = node.with({ children })
  while (current.children?.length === 1) {
    const child = current.children[0]
    if (!isCompressibleChild(child) || !current.sameBounds(child, PT.SAME_BOUNDS)) break
    current = mergeAttributes(current, child).with({
      children: child.children ?? [],
    })
  }
  return current
}

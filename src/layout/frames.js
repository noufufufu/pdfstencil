import { Box } from './Box.js'
import { HORIZONTAL, VERTICAL, intervalOverlap, near } from './axis.js'
import { PT } from './tolerances.js'

const edgeSides = ['top', 'right', 'bottom', 'left']

/** 同一軸上に並ぶ太線群を「トラック → 連続ラン」に束ねる */
function lineRuns(boxes, axis) {
  const tracks = []
  for (const box of boxes.toSorted((a, b) => a[axis.crossStart] - b[axis.crossStart])) {
    const track = tracks.at(-1)
    if (track && box[axis.crossStart] <= track.far + PT.CONTACT && box[axis.crossEnd] >= track.near - PT.CONTACT) {
      track.near = Math.min(track.near, box[axis.crossStart])
      track.far = Math.max(track.far, box[axis.crossEnd])
      track.boxes.push(box)
    } else {
      tracks.push({ near: box[axis.crossStart], far: box[axis.crossEnd], boxes: [box] })
    }
  }

  const runs = []
  for (const { near: trackNear, far: trackFar, boxes: trackBoxes } of tracks) {
    const axisPos = (trackNear + trackFar) / 2
    let run
    for (const box of trackBoxes.sort((a, b) => a[axis.start] - b[axis.start])) {
      const start = box[axis.start], end = box[axis.end]
      if (!run || start > run.end + PT.ALIGN) {
        run = {
          near: trackNear,
          far: trackFar,
          axis: axisPos,
          start,
          end,
          crossMin: box[axis.crossStart],
          crossMax: box[axis.crossEnd],
          parts: [],
          crossings: new Set(),
        }
        runs.push(run)
      } else {
        run.end = Math.max(run.end, end)
        run.crossMin = Math.min(run.crossMin, box[axis.crossStart])
        run.crossMax = Math.max(run.crossMax, box[axis.crossEnd])
      }
      run.parts.push({ box, start, end })
    }
  }
  return runs
}

function connectRuns(horizontal, vertical) {
  for (const h of horizontal) {
    const bounds = new Box({ left: h.start, right: h.end, top: h.crossMin, bottom: h.crossMax })
    for (const v of vertical) {
      const other = new Box({ left: v.crossMin, right: v.crossMax, top: v.start, bottom: v.end })
      if (!bounds.touches(other, PT.SAME_BOUNDS) || !h.parts.some(a => v.parts.some(b => a.box.touches(b.box, PT.SAME_BOUNDS)))) continue
      h.crossings.add(v)
      v.crossings.add(h)
    }
  }
}

function findFrameCandidates(horizontal) {
  const candidates = []
  for (const top of horizontal) {
    const sidesByBottom = new Map()
    for (const vertical of top.crossings) {
      for (const bottom of vertical.crossings) {
        if (bottom.near - top.far <= PT.SAME_BOUNDS) continue
        if (!sidesByBottom.has(bottom)) sidesByBottom.set(bottom, [])
        sidesByBottom.get(bottom).push(vertical)
      }
    }
    for (const [bottom, sides] of sidesByBottom) {
      // A vertical divider connected to both edges already separates adjacent candidates.
      for (let index = 1; index < sides.length; index++) {
        const left = sides[index - 1], right = sides[index]
        if (right.near - left.far <= PT.SAME_BOUNDS) continue
        const divided = [...left.crossings].some(line =>
          line.near > top.far && line.far < bottom.near && right.crossings.has(line))
        if (divided) continue
        candidates.push(new Box({
          left: left.axis,
          top: top.axis,
          right: right.axis,
          bottom: bottom.axis,
          runs: { top, right, bottom, left },
        }))
      }
    }
  }
  return candidates
}

/** candidate の領域が、より小さい内側の枠群で隙間なく敷き詰められているか */
function coveredByFrames(candidate, frames, tolerance = 0) {
  const inside = frames.filter(frame =>
    frame !== candidate &&
    candidate.contains(frame, tolerance) &&
    (tolerance === 0 || frame.area < candidate.area - tolerance))
  if (inside.length < 2) return false
  const xs = [...new Set([
    candidate.left,
    candidate.right,
    ...inside.flatMap(f => tolerance === 0
      ? [f.left, f.right]
      : [Math.max(candidate.left, f.left), Math.min(candidate.right, f.right)]),
  ])].sort((a, b) => a - b)
  const ordered = inside.toSorted(Box.readingOrder)
  for (let i = 1; i < xs.length; i++) {
    if (tolerance > 0 && xs[i] - xs[i - 1] <= tolerance) continue
    let bottom = candidate.top
    for (const frame of ordered) {
      if (frame.top > bottom + tolerance) break
      if (frame.left <= xs[i - 1] + tolerance && frame.right >= xs[i] - tolerance) {
        bottom = Math.max(bottom, frame.bottom)
      }
    }
    if (bottom < candidate.bottom - tolerance) return false
  }
  return true
}

function edgeReferences(run, start, end) {
  return run.parts.flatMap(part => {
    const from = Math.max(start, part.start), to = Math.min(end, part.end)
    return from < to ? [{ boxId: part.box.id, start: from, end: to }] : []
  })
}

/** 交差する水平・垂直の太線ランから閉じた矩形枠（frame）を検出する */
export function findFrames(nodes) {
  const lines = nodes.filter(box => box.isThickLine)
  const horizontal = lineRuns(lines.filter(box => box.isHorizontal), HORIZONTAL)
  const vertical = lineRuns(lines.filter(box => box.width < box.height), VERTICAL)
  if (horizontal.length < 2 || vertical.length < 2) return []
  connectRuns(horizontal, vertical)
  const candidates = findFrameCandidates(horizontal).sort((a, b) => a.area - b.area || Box.readingOrder(a, b))
  const frames = [], seen = new Set()
  for (const candidate of candidates) {
    const { left, top, right, bottom, runs } = candidate
    const id = 'frame/' + [left, top, right, bottom].join(',')
    if (seen.has(id)) continue
    seen.add(id)
    if (coveredByFrames(candidate, frames)) continue
    const edges = {
      top: edgeReferences(runs.top, left, right),
      right: edgeReferences(runs.right, top, bottom),
      bottom: edgeReferences(runs.bottom, left, right),
      left: edgeReferences(runs.left, top, bottom),
    }
    frames.push(new Box({ id, kind: 'frame', label: '枠線', left, top, right, bottom, edges }))
  }
  return frames
}

/** box のいずれかの辺が line（罫線・太線）と重なっていればその辺名を返す */
function sharedBorderSide(box, line) {
  const width = line.width
  const height = line.height
  if (width >= height) {
    const overlap = intervalOverlap(box.left, box.right, line.left, line.right)
    const minSpan = Math.min(box.width, width)
    if (overlap <= 0 || overlap < minSpan - 2 * height - PT.CONTACT) return null
    if (line.top <= box.top + PT.CONTACT && line.bottom >= box.top - PT.CONTACT) return 'top'
    if (line.top <= box.bottom + PT.CONTACT && line.bottom >= box.bottom - PT.CONTACT) return 'bottom'
    return null
  }
  const overlap = intervalOverlap(box.top, box.bottom, line.top, line.bottom)
  const minSpan = Math.min(box.height, height)
  if (overlap <= 0 || overlap < minSpan - 2 * width - PT.CONTACT) return null
  if (line.left <= box.left + PT.CONTACT && line.right >= box.left - PT.CONTACT) return 'left'
  if (line.left <= box.right + PT.CONTACT && line.right >= box.right - PT.CONTACT) return 'right'
  return null
}

function lineEdgeReference(box, line, side) {
  const [start, end] = side === 'top' || side === 'bottom'
    ? [Math.max(box.left, line.left), Math.min(box.right, line.right)]
    : [Math.max(box.top, line.top), Math.min(box.bottom, line.bottom)]
  return { boxId: line.id, start, end }
}

function expandFrameEdge(frame, line, side) {
  if (side === 'left') frame.left = Math.min(frame.left, line.left)
  if (side === 'right') frame.right = Math.max(frame.right, line.right)
  if (side === 'top') frame.top = Math.min(frame.top, line.top)
  if (side === 'bottom') frame.bottom = Math.max(frame.bottom, line.bottom)
}

function trimOpposingEdge(frame, line, side) {
  if (side === 'left' && line.right < frame.right) frame.left = Math.max(frame.left, line.right)
  if (side === 'top' && line.bottom < frame.bottom) frame.top = Math.max(frame.top, line.bottom)
}

function emptyEdges() {
  return { top: [], right: [], bottom: [], left: [] }
}

function cloneEdges(edges) {
  return edges
    ? { top: [...edges.top], right: [...edges.right], bottom: [...edges.bottom], left: [...edges.left] }
    : emptyEdges()
}

function appendEdgeRef(frame, line, side) {
  if (!frame.edges) frame.edges = emptyEdges()
  const ref = lineEdgeReference(frame, line, side)
  if (!frame.edges[side].some(part => part.boxId === ref.boxId)) {
    frame.edges[side].push(ref)
  }
}

function mergeFrameEdges(target, source) {
  if (!source.edges) return
  for (const side of edgeSides) {
    for (const part of source.edges[side] ?? []) {
      if (!target.edges[side].some(p => p.boxId === part.boxId)) target.edges[side].push(part)
    }
  }
}

function pruneRedundantFrames(frames) {
  // 1. ほぼ同一サイズの重複枠を 1 つに統合（外側の大きい方を残し edges をマージ）
  const byAreaDesc = frames.toSorted((a, b) => b.area - a.area || Box.readingOrder(a, b))
  const unique = []
  for (const frame of byAreaDesc) {
    const dup = unique.find(Box.sameBoundsAs(frame, PT.SAME_BOUNDS))
    if (dup) mergeFrameEdges(dup, frame)
    else unique.push(frame)
  }
  // 2. 内側の小さい枠群で完全に敷き詰められる外枠を除去
  const kept = []
  for (const frame of unique.toSorted((a, b) => a.area - b.area || Box.readingOrder(a, b))) {
    if (coveredByFrames(frame, kept, PT.SAME_BOUNDS)) continue
    kept.push(frame)
  }
  return kept
}

function splitFramesByRects(frames, rects) {
  const tolerance = PT.SAME_BOUNDS
  const result = []
  for (const frame of frames) {
    const inside = rects.filter(Box.containedIn(frame, tolerance))

    const yCuts = new Set()
    const xCuts = new Set()
    for (const rect of inside) {
      const spansWidth = near(rect.left, frame.left, tolerance) && near(rect.right, frame.right, tolerance)
      const spansHeight = near(rect.top, frame.top, tolerance) && near(rect.bottom, frame.bottom, tolerance)
      if (spansWidth) {
        if (rect.top > frame.top + tolerance && rect.top < frame.bottom - tolerance) yCuts.add(rect.top)
        if (rect.bottom > frame.top + tolerance && rect.bottom < frame.bottom - tolerance) yCuts.add(rect.bottom)
      }
      if (spansHeight) {
        if (rect.left > frame.left + tolerance && rect.left < frame.right - tolerance) xCuts.add(rect.left)
        if (rect.right > frame.left + tolerance && rect.right < frame.right - tolerance) xCuts.add(rect.right)
      }
    }

    if (!yCuts.size && !xCuts.size) {
      result.push(frame)
      continue
    }

    const ys = [frame.top, ...[...yCuts].sort((a, b) => a - b), frame.bottom]
    const xs = [frame.left, ...[...xCuts].sort((a, b) => a - b), frame.right]
    let part = 0
    for (let yi = 1; yi < ys.length; yi++) {
      if (ys[yi] - ys[yi - 1] <= tolerance) continue
      for (let xi = 1; xi < xs.length; xi++) {
        if (xs[xi] - xs[xi - 1] <= tolerance) continue
        result.push(frame.with({
          id: frame.id + '/part/' + (++part),
          left: xs[xi - 1],
          top: ys[yi - 1],
          right: xs[xi],
          bottom: ys[yi],
        }))
      }
    }
  }
  return result
}

function createFramesFromBorderedRects(rects, lines, existingFrames) {
  const frameSharedLines = new Map(existingFrames.map(frame => [frame, new Set()]))
  for (const frame of existingFrames) {
    for (const line of lines) {
      if (sharedBorderSide(frame, line)) frameSharedLines.get(frame).add(line)
    }
  }

  const created = []
  for (const rect of rects) {
    const hasUnframedBorder = lines.some(line =>
      sharedBorderSide(rect, line) &&
      !existingFrames.some(frame => frame.contains(rect) && frameSharedLines.get(frame).has(line)))
    if (!hasUnframedBorder) continue
    created.push(new Box({
      id: 'frame/border/' + rect.id,
      kind: 'frame',
      label: '枠線',
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      edges: emptyEdges(),
    }))
  }
  return created
}

function frameBorderSide(frame, line) {
  const side = sharedBorderSide(frame, line)
  if (side) return side
  if (!frame.edges) return null
  for (const edgeSide of edgeSides) {
    if (frame.edges[edgeSide]?.some(part => part.boxId === line.id)) return edgeSide
  }
  return null
}

function absorbBorderLines(frames, lines) {
  const consumed = new Set()
  let changed = true
  while (changed) {
    changed = false
    for (const line of lines) {
      if (consumed.has(line)) continue
      const hits = []
      for (const frame of frames) {
        const side = frameBorderSide(frame, line)
        if (side) hits.push({ frame, side })
      }
      if (!hits.length) continue
      consumed.add(line)
      changed = true

      const hasLeftOwner = hits.some(h => h.side === 'right')
      const hasRightNeighbor = hits.some(h => h.side === 'left')
      const hasTopOwner = hits.some(h => h.side === 'bottom')
      const hasBottomNeighbor = hits.some(h => h.side === 'top')

      for (const { frame, side } of hits) {
        if ((side === 'left' && hasLeftOwner && hasRightNeighbor) ||
            (side === 'top' && hasTopOwner && hasBottomNeighbor)) {
          trimOpposingEdge(frame, line, side)
        } else {
          expandFrameEdge(frame, line, side)
          appendEdgeRef(frame, line, side)
        }
      }
    }
  }
  return consumed
}

/** 枠線・矩形・罫線／太線の共有辺を解決し、冗長枠の剪定と矩形による分割を行う */
export function resolveFrameBorders(nodes) {
  const lines = nodes.filter(box => box.isBorderLine)
  if (!lines.length) return nodes

  const existingFrames = nodes.filter(box => box.kind === 'frame')
  const rects = nodes.filter(box => box.kind === 'rect' && !box.isThickLine && box.area > 0)

  const copiedFrames = existingFrames.map(frame => frame.with({ edges: cloneEdges(frame.edges) }))
  const rectFrames = createFramesFromBorderedRects(rects, lines, existingFrames)
  const allFrames = [...copiedFrames, ...rectFrames]
  const consumed = absorbBorderLines(allFrames, lines)

  const keptFrames = pruneRedundantFrames(splitFramesByRects(pruneRedundantFrames(allFrames), rects))
  const nonFrames = nodes.filter(box => !consumed.has(box) && box.kind !== 'frame')
  return [...nonFrames, ...keptFrames]
}

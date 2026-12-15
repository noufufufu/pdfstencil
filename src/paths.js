import { Util } from 'pdfjs-dist'

// The packed drawing operators in PDF.js 6's constructPath payload.
const operators = ['moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'closePath']
const pointCounts = [1, 1, 3, 2, 0]

export function readContours(data, matrix) {
  const contours = []
  let current
  for (let i = 0; i < data.length;) {
    const op = data[i++]
    const points = Array.from({ length: pointCounts[op] }, () => [data[i++], data[i++]])
    if (op === 0) {
      current = { points: [], commands: [], segments: [], bounds: [Infinity, Infinity, -Infinity, -Infinity] }
      contours.push(current)
    }
    if (!current) break
    const mapped = points.map(point => {
      const result = point.slice()
      Util.applyTransform(result, matrix)
      return result
    })
    current.commands.push([operators[op], mapped.flat()])
    if (op === 4) {
      current.closed = true
      if (current.segments.length) current.segments.push([current.last, current.start])
      current.last = current.start
    } else if (op === 0) {
      current.start = current.last = mapped[0]
      current.points.push(points[0])
    } else {
      const end = mapped.at(-1)
      const segment = [current.last, ...mapped]
      current.segments.push(segment)
      if (op === 2 || op === 3) {
        current.curved = true
        const cubic = op === 2 ? segment : [segment[0],
          between(segment[0], segment[1], 2 / 3), between(end, segment[1], 2 / 3), end]
        Util.bezierBoundingBox(...cubic.flat(), current.bounds)
      } else current.points.push(points[0])
      Util.pointBoundingBox(...current.last, current.bounds)
      Util.pointBoundingBox(...end, current.bounds)
      current.last = end
    }
  }
  return contours.filter(contour => contour.segments.length)
}

export function rectanglePoints(contour, filled) {
  const { points, closed, curved } = contour
  if (curved) return null
  const first = points[0], last = points.at(-1)
  const returnsToStart = first[0] === last[0] && first[1] === last[1]
  const vertices = returnsToStart ? points.slice(0, -1) : points
  if (!(filled || closed || returnsToStart) || vertices.length !== 4) return null
  if (vertices[0][0] === vertices[2][0] || vertices[0][1] === vertices[2][1]) return null
  return vertices.every(([x, y], i) => {
    const next = vertices[(i + 1) % 4]
    return x === next[0] || y === next[1]
  }) ? vertices : null
}

function between(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

function canvasPath(contour) {
  const path = new Path2D()
  for (const [name, args] of contour.commands) path[name](...args)
  return path
}

export function holeContours(contours, fillRule, context) {
  const holes = new Set()
  if (!fillRule || contours.length < 2) return holes
  const full = new Path2D()
  const paths = contours.map(canvasPath)
  paths.forEach(path => full.addPath(path))
  contours.forEach((contour, i) => {
    const segments = [...contour.segments, [contour.last, contour.start]]
    let hole = false
    for (let points of segments) {
      // De Casteljau at t=0.5. The last two points also give the tangent.
      while (points.length > 2) points = points.slice(1).map((p, j) => between(points[j], p, .5))
      const [a, b] = points
      const dx = b[0] - a[0], dy = b[1] - a[1]
      const length = Math.hypot(dx, dy)
      if (!length) continue
      const [x, y] = between(a, b, .5)
      const probe = Math.min(.05, length / 10)
      const nx = -dy / length * probe, ny = dx / length * probe
      const p = [x + nx, y + ny], q = [x - nx, y - ny]
      const pInside = context.isPointInPath(paths[i], ...p)
      const qInside = context.isPointInPath(paths[i], ...q)
      if (pInside === qInside) continue
      const inside = pInside ? p : q, outside = pInside ? q : p
      if (context.isPointInPath(full, ...inside, fillRule) ||
          !context.isPointInPath(full, ...outside, fillRule)) return
      hole = true
    }
    if (hole) holes.add(contour)
  })
  return holes
}

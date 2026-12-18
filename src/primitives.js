import { OPS, Util } from 'pdfjs-dist'
import { holeContours, readContours, rectanglePoints } from './paths.js'

// Coordinates use the rotated, cropped page at scale 1, with the origin at top left.
export function textBoxesFromContent(content, viewport, itemOpacity = null) {
  const items = content?.items ?? []
  const styles = content?.styles ?? {}
  const boxes = []
  const hiddenBoxes = []
  const boxesByIndex = new Map()

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!item?.str?.trim()) continue
    const isHidden = Boolean(itemOpacity && itemOpacity[i] === 0)

    const tx = Util.transform(viewport.transform, item.transform)
    const [a, b, c, d, e, f] = tx
    const style = styles[item.fontName]
    const vertical = Boolean(style?.vertical || item.dir === 'ttb')
    const fontHeight = Math.hypot(c, d) || item.height || Math.hypot(a, b)
    if (!fontHeight) continue

    const rawAscent = style?.ascent
    const rawDescent = style?.descent
    const ascentRatio = (Number.isFinite(rawAscent) && rawAscent > 0 && Number.isFinite(rawDescent) && rawDescent < 0)
      ? rawAscent / (rawAscent - rawDescent)
      : (Number.isFinite(rawAscent) && rawAscent > 0 ? Math.min(rawAscent, 1) : 0.8)

    const angle = Math.atan2(b, a)
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)

    let localLeft, localRight, localTop, localBottom
    if (vertical) {
      const adv = item.height > 0 ? item.height : Math.abs(item.width)
      const w = item.width > 0 ? item.width : fontHeight
      localLeft = -w / 2
      localRight = w / 2
      localTop = 0
      localBottom = adv
    } else {
      const w = item.width > 0 ? item.width : fontHeight * item.str.length * 0.5
      localLeft = 0
      localRight = w
      localTop = -fontHeight * ascentRatio
      localBottom = localTop + fontHeight
    }

    const corners = [
      [localLeft, localTop],
      [localRight, localTop],
      [localRight, localBottom],
      [localLeft, localBottom],
    ]
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const [lx, ly] of corners) {
      const x = e + lx * cos - ly * sin
      const y = f + lx * sin + ly * cos
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      if (y > bottom) bottom = y
    }

    const box = {
      id: 's' + i,
      kind: 'string',
      label: item.str,
      fontKey: JSON.stringify([item.fontName, ...item.transform.slice(0, 4)]),
      left,
      right,
      top,
      bottom,
      lineHeight: fontHeight,
    }
    if (isHidden) {
      hiddenBoxes.push(box)
    } else {
      boxes.push(box)
      boxesByIndex.set(i, box)
    }
  }
  return { boxes, hiddenBoxes, boxesByIndex }
}

/**
 * 透明度 0（ca=0 等）で配置されたテキストのうち、同位置に文字輪郭のベクターパスが重なっているものを
 * 有効な文字列として復活させ、代わりに重なっていた文字輪郭パスを graphics から除外する。
 */
export function recoverOutlinedText(visibleStrings, hiddenStrings, graphics) {
  if (!hiddenStrings?.length) return { strings: visibleStrings, graphics }

  const candidatePaths = graphics.filter(g => g.kind === 'path' || g.kind === 'rect')
  if (!candidatePaths.length) return { strings: visibleStrings, graphics }

  const recovered = []
  const suppressed = new Set()

  for (const h of hiddenStrings) {
    const hHeight = h.lineHeight || (h.bottom - h.top)
    const pad = Math.max(2, hHeight * 0.25)
    const hcx = (h.left + h.right) / 2
    const matched = []
    for (const p of candidatePaths) {
      const ph = p.bottom - p.top
      const pw = p.right - p.left
      // 文字 1 行分の高さ帯から大きく外れる図形は除外
      if (ph > hHeight * 1.6) continue
      // 極細パスは通常罫線だが、透明文字の BB 内に収まる短いパス（'-', '.', ',' 等）は文字記号として復活させる
      const isShortGlyph = ph >= 0.3
        && pw <= Math.max(hHeight * 1.5, (h.right - h.left) + pad * 2)
        && p.left >= h.left - pad && p.right <= h.right + pad
        && p.top >= h.top - pad && p.bottom <= h.bottom + pad
      if (ph < hHeight * 0.3 && !isShortGlyph) continue
      const overlapY = Math.min(h.bottom, p.bottom) - Math.max(h.top, p.top)
      if (overlapY < Math.min(hHeight, ph) * 0.4) continue
      const pcx = (p.left + p.right) / 2
      const pInsideH = pcx >= h.left - pad && pcx <= h.right + pad
      const hInsideP = hcx >= p.left - pad && hcx <= p.right + pad
      if (pInsideH || hInsideP) {
        matched.push(p)
      }
    }
    if (matched.length) {
      recovered.push(h)
      for (const p of matched) suppressed.add(p)
    }
  }

  if (!recovered.length) return { strings: visibleStrings, graphics }
  const mergedStrings = [...visibleStrings, ...recovered].sort((a, b) => {
    const ia = Number(a.id.slice(1))
    const ib = Number(b.id.slice(1))
    return ia - ib
  })
  const filteredGraphics = graphics.filter(g => !suppressed.has(g))
  return { strings: mergedStrings, graphics: filteredGraphics }
}

export function textBoxes(items, spans, scale, sheet) {
  const origin = sheet.getBoundingClientRect()
  const boxes = []
  items.forEach((item, i) => {
    const span = spans[i]
    if (!item.str.trim() || !span?.isConnected || span.style.opacity === '0') return
    const r = span.getBoundingClientRect()
    const style = getComputedStyle(span)
    const fontScale = Number(style.getPropertyValue('--min-font-size')) || 1
    const lineHeight = parseFloat(style.lineHeight) / fontScale
    boxes.push({
      id: 's' + i, kind: 'string', label: item.str,
      fontKey: JSON.stringify([item.fontName, ...item.transform.slice(0, 4)]),
      left: (r.left - origin.left) / scale, right: (r.right - origin.left) / scale,
      top: (r.top - origin.top) / scale, bottom: (r.bottom - origin.top) / scale,
      lineHeight: (lineHeight || r.height) / scale,
    })
  })
  return boxes
}

export function graphicsCollector(viewport) {
  let matrix = viewport.transform, width = 1
  const initialColor = '#000000'
  let fillColor = initialColor, strokeColor = initialColor
  const pageBounds = [0, 0, viewport.width, viewport.height]
  let clipBounds = pageBounds, pendingClip = null, pathContext
  let textMode = 0, textClip
  const stack = [], boxes = []
  const textClips = []
  const stroked = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke,
    OPS.closeFillStroke, OPS.closeEOFillStroke])
  const evenOdd = new Set([OPS.eoFill, OPS.eoFillStroke, OPS.closeEOFillStroke])

  function saveState() {
    stack.push([matrix, width, clipBounds, textMode, fillColor, strokeColor])
  }

  function restoreState() {
    if (stack.length) [matrix, width, clipBounds, textMode, fillColor, strokeColor] = stack.pop()
  }

  function intersectBounds([l, t, r, b]) {
    const left = Math.max(l, clipBounds[0]), top = Math.max(t, clipBounds[1])
    const right = Math.min(r, clipBounds[2]), bottom = Math.min(b, clipBounds[3])
    return right >= left && bottom >= top ? { left, top, right, bottom } : null
  }

  function formBounds(index, rect, transform, label) {
    if (!rect) return
    const bounds = [Infinity, Infinity, -Infinity, -Infinity]
    Util.axialAlignedBoundingBox(rect, transform, bounds)
    const [left, top, right, bottom] = bounds
    boxes.push({ id: 'bbox' + index, kind: 'bbox', label, left, top, right, bottom })
  }

  function imageBox(index, transform = matrix) {
    // Image drawing operators place the source image into a unit square.
    const bounds = [Infinity, Infinity, -Infinity, -Infinity]
    Util.axialAlignedBoundingBox([0, 0, 1, 1], transform, bounds)
    const box = intersectBounds(bounds)
    if (box && box.left < box.right && box.top < box.bottom) {
      boxes.push({ id: 'i' + index, kind: 'image', label: '画像', ...box })
    }
  }

  function repeatedImages(index, [a, b, c, d], positions) {
    for (let i = 0; i < positions.length; i += 2) {
      imageBox(index + '-' + (i / 2), Util.transform(matrix, [a, b, c, d, positions[i], positions[i + 1]]))
    }
  }

  function straightBoxes(contour, rectangle, dx, dy, id, paint) {
    const points = rectangle ?? contour.points
    const [a,b,c,d,e,f] = matrix
    const transformed = points.map(([x,y]) => [a*x+c*y+e, b*x+d*y+f])
    const parts = rectangle ? [transformed] : transformed.slice(1).map((p,i) => [transformed[i],p])
    if (!rectangle && contour.closed && points.length > 2) parts.push([transformed.at(-1), transformed[0]])
    // 2D 矩形（rect）はストローク中心線を論理境界とし、隣接セルの線幅ぶん重複による VBox/HBox 分割阻害を防ぐ。
    // 1D 罫線（rule）は線幅を持たせるため ±dx, ±dy を維持する。
    const padX = rectangle ? 0 : dx
    const padY = rectangle ? 0 : dy
    parts.forEach((part,i) => {
      const xs = part.map(p=>p[0]), ys = part.map(p=>p[1])
      const box = intersectBounds([Math.min(...xs)-padX, Math.min(...ys)-padY, Math.max(...xs)+padX, Math.max(...ys)+padY])
      if (!box) return
      const node = { id: id+'-'+i, kind: rectangle ? 'rect' : 'rule', label: rectangle ? '矩形' : '罫線', ...box }
      if (rectangle) Object.assign(node, paint)
      boxes.push(node)
    })
  }

  function pathNode(contours, id, kind, fillRule, dx = 0, dy = 0) {
    const bounds = [Infinity, Infinity, -Infinity, -Infinity]
    for (const { bounds: [l, t, r, b] } of contours) {
      bounds[0] = Math.min(bounds[0], l - dx)
      bounds[1] = Math.min(bounds[1], t - dy)
      bounds[2] = Math.max(bounds[2], r + dx)
      bounds[3] = Math.max(bounds[3], b + dy)
    }
    const box = intersectBounds(bounds)
    if (!box) return null
    if (fillRule && contours.length > 1) pathContext ??= document.createElement('canvas').getContext('2d')
    const holes = holeContours(contours, fillRule, pathContext)
    const children = contours.flatMap((contour, i) => {
      const bounds = intersectBounds(contour.bounds)
      if (!bounds) return []
      const hole = holes.has(contour)
      return [{ id: id + '-' + i, kind: hole ? 'hole' : 'contour', label: hole ? '穴' : '輪郭',
        ...bounds, commands: contour.commands }]
    })
    const node = { id, kind, label: kind === 'clip' ? 'クリップ範囲' : 'パス', ...box, fillRule, children }
    boxes.push(node)
    return node
  }

  function drawPath(index, [paint, data]) {
    const clipping = pendingClip
    pendingClip = null
    const contours = data[0] ? readContours(data[0], matrix) : []
    if (contours.length && paint !== OPS.endPath) {
      const stroke = stroked.has(paint)
      const filled = paint !== OPS.stroke && paint !== OPS.closeStroke
      const fillRule = filled ? (evenOdd.has(paint) ? 'evenodd' : 'nonzero') : null
      const rectangles = contours.map(contour => rectanglePoints(contour, filled))
      const overlap = filled && contours.some(({ bounds: [l, t, r, b] }, i) =>
        contours.slice(i + 1).some(({ bounds: [x1, y1, x2, y2] }) =>
          l < x2 && x1 < r && t < y2 && y1 < b))
      const dx = stroke ? Math.hypot(matrix[0], matrix[2]) * width / 2 : 0
      const dy = stroke ? Math.hypot(matrix[1], matrix[3]) * width / 2 : 0
      if (!overlap && contours.every((contour, i) => rectangles[i] || (!filled && !contour.curved))) {
        const colors = { fillColor: filled ? fillColor : null, strokeColor: stroke ? strokeColor : null }
        contours.forEach((contour, i) => straightBoxes(contour, rectangles[i], dx, dy, 'g' + index + '-' + i, colors))
      } else pathNode(contours, 'p' + index, 'path', fillRule, dx, dy)
    }
    if (clipping) {
      const node = pathNode(contours, 'clip' + index, 'clip', clipping)
      clipBounds = node ? [node.left, node.top, node.right, node.bottom] : [Infinity, Infinity, -Infinity, -Infinity]
    }
  }

  function visit(index, list) {
    const op = list.fnArray[index], args = list.argsArray[index]
    switch (op) {
      case OPS.save:
        saveState()
        break
      case OPS.beginGroup: {
        saveState()
        const group = args[0]
        const transform = group.matrix ? Util.transform(matrix, group.matrix) : matrix
        formBounds(index, group.bbox, transform, 'グループ BBox')
        break
      }
      case OPS.paintFormXObjectBegin:
        saveState()
        if (args[0]) matrix = Util.transform(matrix, args[0])
        formBounds(index, args[1], matrix, 'Form XObject BBox')
        break
      case OPS.restore: case OPS.endGroup: case OPS.paintFormXObjectEnd: case OPS.endAnnotation:
        restoreState()
        break
      case OPS.beginAnnotation:
        saveState()
        matrix = Util.transform(Util.transform(viewport.transform, args[2]), args[3])
        width = 1
        clipBounds = pageBounds
        textMode = 0
        fillColor = strokeColor = initialColor
        break
      case OPS.transform: matrix = Util.transform(matrix,args); break
      case OPS.setLineWidth: width = args[0]; break
      case OPS.setFillRGBColor: fillColor = args[0]; break
      case OPS.setStrokeRGBColor: strokeColor = args[0]; break
      case OPS.setFillColorN: fillColor = 'pattern'; break
      case OPS.setStrokeColorN: strokeColor = 'pattern'; break
      case OPS.setFillTransparent: fillColor = 'transparent'; break
      case OPS.setStrokeTransparent: strokeColor = 'transparent'; break
      case OPS.setGState:
        for (const [key,value] of args[0]) if (key === 'LW') width = value
        break
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintSolidColorImageMask:
        imageBox(index)
        break
      case OPS.paintImageXObjectRepeat:
        repeatedImages(index, [args[1], 0, 0, args[2]], args[3])
        break
      case OPS.paintImageMaskXObjectRepeat:
        repeatedImages(index, args.slice(1, 5), args[5])
        break
      case OPS.paintInlineImageXObjectGroup:
      case OPS.paintImageMaskXObjectGroup: {
        const images = op === OPS.paintInlineImageXObjectGroup ? args[1] : args[0]
        images.forEach(({ transform }, i) => imageBox(index + '-' + i, Util.transform(matrix, transform)))
        break
      }
      case OPS.clip: pendingClip = 'nonzero'; break
      case OPS.eoClip: pendingClip = 'evenodd'; break
      case OPS.constructPath: drawPath(index, args); break
      case OPS.setTextRenderingMode: textMode = args[0]; break
      case OPS.beginText:
        textClip = { id: 'text-clip' + index, operations: [], text: '' }
        break
      case OPS.showText:
        if (textMode >= 4 && textClip) {
          textClip.operations.push(index)
          textClip.text += args[0].map(glyph => glyph?.unicode ?? '').join('')
        }
        break
      case OPS.endText:
        if (textClip?.operations.length) textClips.push(textClip)
        textClip = null
        break
    }
  }
  return { boxes, textClips, visit }
}

export function textClipBoxesFromBoxes(clips, indicesByOperation, boxesByIndex, recorded, viewport) {
  const boxes = []
  for (const clip of clips) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const index of clip.operations) {
      const itemIndices = indicesByOperation.get(index)
      if (itemIndices?.length) {
        for (const itemIdx of itemIndices) {
          const b = boxesByIndex.get(itemIdx)
          if (!b) continue
          left = Math.min(left, b.left)
          top = Math.min(top, b.top)
          right = Math.max(right, b.right)
          bottom = Math.max(bottom, b.bottom)
        }
      } else if (recorded && index < recorded.length && !recorded.isEmpty(index)) {
        left = Math.min(left, recorded.minX(index) * viewport.width)
        top = Math.min(top, recorded.minY(index) * viewport.height)
        right = Math.max(right, recorded.maxX(index) * viewport.width)
        bottom = Math.max(bottom, recorded.maxY(index) * viewport.height)
      }
    }
    if (left <= right && top <= bottom) {
      const text = clip.text.trim()
      boxes.push({ id: clip.id, kind: 'text-clip', label: text ? '文字クリップ「' + text + '」' : '文字クリップ',
        left, top, right, bottom })
    }
  }
  return boxes
}

export function textClipBoxes(clips, spansByOperation, recorded, viewport, scale, sheet) {
  const origin = sheet.getBoundingClientRect()
  const boxes = []
  for (const clip of clips) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const index of clip.operations) {
      const spans = spansByOperation.get(index)
      if (spans?.length) {
        for (const span of spans) {
          const r = span.getBoundingClientRect()
          left = Math.min(left, (r.left - origin.left) / scale)
          top = Math.min(top, (r.top - origin.top) / scale)
          right = Math.max(right, (r.right - origin.left) / scale)
          bottom = Math.max(bottom, (r.bottom - origin.top) / scale)
        }
      } else if (recorded && index < recorded.length && !recorded.isEmpty(index)) {
        left = Math.min(left, recorded.minX(index) * viewport.width)
        top = Math.min(top, recorded.minY(index) * viewport.height)
        right = Math.max(right, recorded.maxX(index) * viewport.width)
        bottom = Math.max(bottom, recorded.maxY(index) * viewport.height)
      }
    }
    if (left <= right && top <= bottom) {
      const text = clip.text.trim()
      boxes.push({ id: clip.id, kind: 'text-clip', label: text ? '文字クリップ「' + text + '」' : '文字クリップ',
        left, top, right, bottom })
    }
  }
  return boxes
}

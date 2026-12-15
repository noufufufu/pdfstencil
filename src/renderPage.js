import { OPS, TextLayer } from 'pdfjs-dist'
import { graphicsCollector, recoverOutlinedText, textBoxesFromContent, textClipBoxesFromBoxes } from './primitives'
import { buildLayout } from './layout/index.js'

const compact = text => text.normalize('NFKC').replace(/\s/gu, '')

// TextContent supplies Unicode and geometry. The painting operators carry the
// colours and visibility, and may split a single text item across several runs.
function textPaint() {
  let state = { fill: '#000', stroke: '#000', mode: 0, opacity: 1 }
  const stack = []
  const runs = []
  let length = 0
  let annotation = false
  function filter(index, list) {
    const op = list.fnArray[index]
    const args = list.argsArray[index]
    if (op === OPS.beginAnnotation) annotation = true
    if (op === OPS.endAnnotation) annotation = false
    if (annotation) return true
    switch (op) {
      case OPS.save:
      case OPS.paintFormXObjectBegin: stack.push({ ...state }); break
      case OPS.restore:
      case OPS.paintFormXObjectEnd: state = stack.pop() ?? state; break
      case OPS.setFillRGBColor: state.fill = args[0]; break
      case OPS.setStrokeRGBColor: state.stroke = args[0]; break
      case OPS.setFillTransparent: state.fill = 'transparent'; break
      case OPS.setTextRenderingMode: state.mode = args[0]; break
      case OPS.setGState:
        for (const [key, value] of args[0]) if (key === 'ca') state.opacity = value
        break
      case OPS.showText: {
        const text = compact(args[0].map(glyph => glyph?.unicode ?? '').join(''))
        length += text.length
        runs.push({ index, text, end: length, color: state.mode === 1 ? state.stroke : state.fill,
          opacity: state.mode >= 3 ? 0 : state.opacity })
        // Preserve clipping text in the graphics layer to retain the clip path.
        return state.mode >= 4
      }
    }
    return true
  }
  function apply(items, spans, page, textClips) {
    const painted = runs.map(run => run.text).join('')
    let cursor = 0
    let runIndex = 0
    const clipOperations = new Set(textClips.flatMap(clip => clip.operations))
    const spansByOperation = new Map()
    const measure = document.createElement('canvas').getContext('2d')
    items.forEach((item, index) => {
      const span = spans[index]
      const text = compact(item.str)
      if (!span || !text) return
      const pos = painted.indexOf(text, cursor)
      if (pos >= 0) {
        while (runs[runIndex]?.end <= pos) runIndex++
        const run = runs[runIndex]
        span.style.color = run.color
        span.style.opacity = run.opacity
        cursor = pos + text.length
        if (clipOperations.size) {
          for (let i = runIndex; i < runs.length; i++) {
            const { index, end, text } = runs[i]
            if (end - text.length >= cursor) break
            if (!clipOperations.has(index)) continue
            if (!spansByOperation.has(index)) spansByOperation.set(index, [])
            spansByOperation.get(index).push(span)
          }
        }
      }
      const font = page.commonObjs.has(item.fontName) && page.commonObjs.get(item.fontName)
      const name = (font?.name ?? '').replace(/^[A-Z]{6}\+/, '')
      const family = name.replace(/[-,](Bold|Italic|Oblique|Regular).*$|(?:PS)?MT$/i, '')
      const localFamily = { Arial: 'Arial', Helvetica: 'Arial', TimesNewRoman: 'Times New Roman',
        Times: 'Times New Roman', CourierNew: 'Courier New', Courier: 'Courier New',
        MSGothic: 'MS Gothic', MSMincho: 'MS Mincho', YuGothic: 'Yu Gothic' }[family] ?? family
      if (localFamily) span.style.fontFamily = JSON.stringify(localFamily) + ', ' + span.style.fontFamily
      span.style.fontWeight = font?.bold || /bold|black/i.test(name) ? 'bold' : 'normal'
      span.style.fontStyle = font?.italic || /italic|oblique/i.test(name) ? 'italic' : 'normal'
      const height = span.style.getPropertyValue('--font-height')
      measure.font = [span.style.fontStyle, span.style.fontWeight, height, span.style.fontFamily].join(' ')
      const width = measure.measureText(item.str).width
      if (width && item.width && item.dir !== 'ttb') span.style.setProperty('--scale-x', item.width / width)
    })
    return spansByOperation
  }
  function resolve(items, textClips) {
    const painted = runs.map(run => run.text).join('')
    let cursor = 0
    let runIndex = 0
    const clipOperations = new Set(textClips.flatMap(clip => clip.operations))
    const opacityByItem = new Array(items.length).fill(1)
    const indicesByOperation = new Map()
    items.forEach((item, index) => {
      const text = compact(item.str)
      if (!text) return
      const pos = painted.indexOf(text, cursor)
      if (pos >= 0) {
        while (runs[runIndex]?.end <= pos) runIndex++
        const run = runs[runIndex]
        opacityByItem[index] = run.opacity
        cursor = pos + text.length
        if (clipOperations.size) {
          for (let i = runIndex; i < runs.length; i++) {
            const { index: opIndex, end, text: runText } = runs[i]
            if (end - runText.length >= cursor) break
            if (!clipOperations.has(opIndex)) continue
            if (!indicesByOperation.has(opIndex)) indicesByOperation.set(opIndex, [])
            indicesByOperation.get(opIndex).push(index)
          }
        }
      }
    })
    return { opacityByItem, indicesByOperation }
  }
  return { filter, apply, resolve }
}

export async function renderPage(page, availableWidth, signal) {
  const natural = page.getViewport({ scale: 1 })
  const scale = Math.min(4 / 3, availableWidth / natural.width)
  const viewport = page.getViewport({ scale })
  const sheet = document.createElement('article')
  sheet.className = 'sheet'
  sheet.setAttribute('aria-label', page.pageNumber + ' ページ')
  sheet.style.width = viewport.width + 'px'
  sheet.style.height = viewport.height + 'px'
  sheet.style.setProperty('--total-scale-factor', scale * page.userUnit)

  const canvas = document.createElement('canvas')
  const ratio = Math.min(window.devicePixelRatio || 1, 2, 8192 / Math.max(viewport.width, viewport.height),
    Math.sqrt(8000000 / (viewport.width * viewport.height)))
  canvas.width = Math.max(1, Math.ceil(viewport.width * ratio))
  canvas.height = Math.max(1, Math.ceil(viewport.height * ratio))
  const paint = textPaint()
  const graphics = graphicsCollector(natural)
  const draw = page.render({ canvas, viewport, recordOperations: true, transform: [ratio, 0, 0, ratio, 0, 0],
    operationsFilter(index, list) {
      graphics.visit(index, list)
      return paint.filter(index, list)
    } })
  let layer
  const cancel = () => { draw.cancel(); layer?.cancel() }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const [, content] = await Promise.all([draw.promise, page.getTextContent()])
    signal.throwIfAborted()
    const text = document.createElement('div')
    text.className = 'pdf-text'
    layer = new TextLayer({ textContentSource: content, container: text, viewport })
    await layer.render()
    const clipSpans = paint.apply(content.items, layer.textDivs, page, graphics.textClips)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    signal.throwIfAborted()
    if (!blob) throw new Error('Page image creation failed')
    const image = new Image()
    image.alt = ''
    image.draggable = false
    const url = URL.createObjectURL(blob)
    try {
      image.src = url
      await image.decode()
      signal.throwIfAborted()
    } finally {
      URL.revokeObjectURL(url)
    }
    sheet.append(image, text)
    return {
      sheet,
      rawInput() {
        const { opacityByItem, indicesByOperation } = paint.resolve(content.items, graphics.textClips)
        const { boxes: visibleStrings, hiddenBoxes, boxesByIndex } = textBoxesFromContent(content, natural, opacityByItem)
        const clips = textClipBoxesFromBoxes(graphics.textClips, indicesByOperation, boxesByIndex, page.recordedBBoxes, natural)
        const { strings, graphics: cleanGraphics } = recoverOutlinedText(visibleStrings, hiddenBoxes, [...graphics.boxes, ...clips])
        return {
          strings,
          graphics: cleanGraphics,
          viewport: { width: natural.width, height: natural.height },
          pageNumber: page.pageNumber,
        }
      },
      inspect() {
        const input = this.rawInput()
        return buildLayout(input.strings, input.graphics, input.viewport, input.pageNumber)
      },
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    canvas.width = canvas.height = 0
  }
}

/**
 * 画面表示を伴わずに 1 ページ分の生プリミティブ（strings / graphics / viewport）だけを抽出する。
 * Canvas 描画（page.render）をスキップし、getOperatorList() と getTextContent() から直接組み立てる。
 * 文字クリップの座標解決に recordedBBoxes が不可欠な場合のみ page.render() にフォールバックする。
 */
export async function extractPageInput(page, signal) {
  const natural = page.getViewport({ scale: 1 })
  const [opList, content] = await Promise.all([page.getOperatorList(), page.getTextContent()])
  signal?.throwIfAborted()

  const paint = textPaint()
  const graphics = graphicsCollector(natural)
  for (let i = 0, len = opList.fnArray.length; i < len; i++) {
    graphics.visit(i, opList)
    paint.filter(i, opList)
  }

  const { opacityByItem, indicesByOperation } = paint.resolve(content.items, graphics.textClips)
  const { boxes: visibleStrings, hiddenBoxes, boxesByIndex } = textBoxesFromContent(content, natural, opacityByItem)

  const needsRecordedBBoxes = !page.recordedBBoxes && graphics.textClips.some(clip =>
    clip.operations.some(opIndex => !indicesByOperation.get(opIndex)?.length)
  )
  if (needsRecordedBBoxes && typeof document !== 'undefined') {
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.ceil(natural.width))
    canvas.height = Math.max(1, Math.ceil(natural.height))
    const draw = page.render({ canvas, viewport: natural, recordOperations: true })
    const cancel = () => { draw.cancel() }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      await draw.promise
      signal?.throwIfAborted()
    } finally {
      signal?.removeEventListener('abort', cancel)
      canvas.width = canvas.height = 0
    }
  }

  const clips = textClipBoxesFromBoxes(graphics.textClips, indicesByOperation, boxesByIndex, page.recordedBBoxes, natural)
  const { strings, graphics: cleanGraphics } = recoverOutlinedText(visibleStrings, hiddenBoxes, [...graphics.boxes, ...clips])
  return {
    strings,
    graphics: cleanGraphics,
    viewport: { width: natural.width, height: natural.height },
    pageNumber: page.pageNumber,
  }
}

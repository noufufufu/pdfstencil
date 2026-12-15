import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
const srcArg = args.find(a => a.startsWith('--src='))?.slice('--src='.length)
  ?? args.find(a => !a.startsWith('-'))
  ?? join(process.env.PDFSTENCIL_SAMPLE_DIR || resolve(root, '..', 'ubertax_sample'), 'receipt_pdf')
const outArg = args.find(a => a.startsWith('--out='))?.slice('--out='.length)
  ?? join(srcArg, 'fixtures')
const receiptDir = resolve(root, srcArg)
const fixtureDir = resolve(root, outArg)
const port = 5175

if (!existsSync(receiptDir)) {
  console.error(`Source PDF directory not found: ${receiptDir}`)
  console.error('Usage: npm run capture:snapshots -- --src=<pdf-dir> [--out=<fixture-dir>]')
  process.exit(1)
}

const pdfFiles = (await readdir(receiptDir))
  .filter(name => name.toLowerCase().endsWith('.pdf'))
  .sort()

await mkdir(fixtureDir, { recursive: true })

function captureHtml() {
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <title>PDFStencil Snapshot Capture</title>
  <link rel="stylesheet" href="/src/style.css">
</head>
<body>
  <main style="padding:20px">
    <h1>Snapshot Capture</h1>
    <pre id="log">Starting...</pre>
    <div id="host" style="position:fixed;left:-99999px;top:0;width:900px;visibility:hidden;pointer-events:none;"></div>
  </main>
  <script type="module">
    import { getDocument, GlobalWorkerOptions, OPS, TextLayer } from 'pdfjs-dist'
    import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
    import { graphicsCollector, textBoxes, textClipBoxes } from '/src/primitives.js'
    import { buildLayout } from '/src/layout/index.js'

    GlobalWorkerOptions.workerSrc = workerUrl
    const assets = new URL('/node_modules/pdfjs-dist/', document.baseURI).href
    const logEl = document.getElementById('log')
    const host = document.getElementById('host')
    const log = (msg) => {
      logEl.textContent += '\\n' + msg
      fetch('/__log', { method: 'POST', body: String(msg) }).catch(() => {})
    }
    window.addEventListener('error', e => log('WINDOW_ERROR: ' + (e.message || e)))
    window.addEventListener('unhandledrejection', e => log('UNHANDLED: ' + (e.reason?.stack || e.reason)))

    const compact = text => text.normalize('NFKC').replace(/\\s/gu, '')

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
          const name = (font?.name ?? '').replace(/^[A-Z]{6}\\+/, '')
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
      return { filter, apply }
    }

    async function extractPage(page, availableWidth = 900) {
      const natural = page.getViewport({ scale: 1 })
      const scale = Math.min(4 / 3, availableWidth / natural.width)
      const viewport = page.getViewport({ scale })
      const sheet = document.createElement('article')
      sheet.className = 'sheet'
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
      const draw = page.render({
        canvas, viewport, recordOperations: true, transform: [ratio, 0, 0, ratio, 0, 0],
        operationsFilter(index, list) {
          graphics.visit(index, list)
          return paint.filter(index, list)
        },
      })
      const [, content] = await Promise.all([draw.promise, page.getTextContent()])
      const text = document.createElement('div')
      text.className = 'pdf-text'
      const layer = new TextLayer({ textContentSource: content, container: text, viewport })
      await layer.render()
      const clipSpans = paint.apply(content.items, layer.textDivs, page, graphics.textClips)
      sheet.append(text)
      host.replaceChildren(sheet)

      const strings = textBoxes(content.items, layer.textDivs, scale, sheet)
      const clips = textClipBoxes(graphics.textClips, clipSpans, page.recordedBBoxes, natural, scale, sheet)
      const allGraphics = [...graphics.boxes, ...clips]
      const size = { width: natural.width, height: natural.height }
      const expected = buildLayout(strings, allGraphics, size, page.pageNumber)
      canvas.width = canvas.height = 0
      return {
        pageNumber: page.pageNumber,
        input: { strings, graphics: allGraphics, viewport: size, pageNumber: page.pageNumber },
        expected,
      }
    }

    async function run() {
      const files = ${JSON.stringify(pdfFiles)}
      for (const file of files) {
        log('Processing: ' + file)
        const res = await fetch('/__pdf/' + encodeURIComponent(file))
        const data = await res.arrayBuffer()
        const task = getDocument({
          data, fontExtraProperties: true,
          cMapUrl: assets + 'cmaps/', cMapPacked: true,
          standardFontDataUrl: assets + 'standard_fonts/',
          wasmUrl: assets + 'wasm/', iccUrl: assets + 'iccs/',
        })
        const pdf = await task.promise
        const pages = []
        for (let p = 1; p <= pdf.numPages; p++) {
          const page = await pdf.getPage(p)
          pages.push(await extractPage(page))
        }
        await task.destroy()
        const saveRes = await fetch('/__save-snapshot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileName: file, pages }),
        })
        if (!saveRes.ok) throw new Error('Save failed for ' + file)
        log('Saved: ' + file + ' (' + pages.length + ' pages)')
      }
      await fetch('/__capture-done', { method: 'POST' })
      log('CAPTURE_DONE')
    }

    run().catch(err => {
      console.error(err)
      log('ERROR: ' + (err?.stack || err))
    })
  </script>
</body>
</html>`
}

let savedCount = 0
let browserProc = null
let userDataDir = null

async function shutdown(code = 0) {
  try { browserProc?.kill() } catch {}
  try { await vite.close() } catch {}
  if (userDataDir) {
    try { await rm(userDataDir, { recursive: true, force: true }) } catch {}
  }
  process.exit(code)
}

const vite = await createServer({
  root,
  configFile: false,
  server: { host: '127.0.0.1', port, strictPort: true },
  plugins: [
    {
      name: 'pdfstencil-snapshot-capture',
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          if (req.url === '/__capture.html') {
            console.log('Serving /__capture.html')
            const html = await server.transformIndexHtml(req.url, captureHtml())
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            res.end(html)
            return
          }
          if (req.url?.startsWith('/__pdf/')) {
            const name = decodeURIComponent(req.url.slice('/__pdf/'.length))
            const data = await readFile(join(receiptDir, basename(name)))
            res.setHeader('Content-Type', 'application/pdf')
            res.end(data)
            return
          }
          if (req.url === '/__log' && req.method === 'POST') {
            const chunks = []
            for await (const chunk of req) chunks.push(chunk)
            console.log('[browser]', Buffer.concat(chunks).toString('utf8'))
            res.end('ok')
            return
          }
          if (req.url === '/__save-snapshot' && req.method === 'POST') {
            const chunks = []
            for await (const chunk of req) chunks.push(chunk)
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            const outName = basename(payload.fileName, '.pdf') + '.json'
            await writeFile(join(fixtureDir, outName), JSON.stringify(payload, null, 2) + '\n', 'utf8')
            savedCount++
            console.log(`Saved snapshot: ${outName} (${payload.pages.length} pages)`)
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ ok: true }))
            return
          }
          if (req.url === '/__capture-done' && req.method === 'POST') {
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ ok: true, savedCount }))
            console.log(`All ${savedCount} snapshots saved. Shutting down...`)
            setTimeout(() => shutdown(0), 200)
            return
          }
          next()
        })
      },
    },
  ],
})

await vite.listen()
const url = `http://127.0.0.1:${port}/__capture.html`
console.log(`Capture server listening at ${url}`)

const browserCandidates = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]
const browserPath = browserCandidates.find(p => existsSync(p))
if (browserPath && !process.argv.includes('--manual')) {
  userDataDir = join(tmpdir(), `pdfstencil-capture-${Date.now()}`)
  console.log(`Launching headless browser: ${browserPath}`)
  browserProc = spawn(browserPath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${userDataDir}`,
    url,
  ], { stdio: 'ignore' })
  setTimeout(() => {
    console.error('Capture timed out after 90s')
    shutdown(1)
  }, 90000).unref()
}

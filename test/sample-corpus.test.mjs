import { readdir, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const DEFAULT_SAMPLE_DIR = resolve(root, '..', 'ubertax_sample')

function parseArgs(argv) {
  const opts = {
    dir: process.env.PDFSTENCIL_SAMPLE_DIR || DEFAULT_SAMPLE_DIR,
    datasets: null,
    formatOnly: false,
    year: null,
    limit: null,
    timeoutSec: 300,
  }
  for (const arg of argv) {
    if (arg === '--format-only') opts.formatOnly = true
    else if (arg.startsWith('--dir=')) {
      opts.dir = resolve(root, arg.slice('--dir='.length).trim())
    } else if (arg.startsWith('--dataset=')) {
      opts.datasets = arg.slice('--dataset='.length).split(',').map(s => s.trim()).filter(Boolean)
    } else if (arg.startsWith('--year=')) {
      opts.year = arg.slice('--year='.length).trim()
    } else if (arg.startsWith('--limit=')) {
      const n = Number(arg.slice('--limit='.length))
      if (Number.isInteger(n) && n > 0) opts.limit = n
    } else if (arg.startsWith('--timeout=')) {
      const n = Number(arg.slice('--timeout='.length))
      if (Number.isInteger(n) && n > 0) opts.timeoutSec = n
    }
  }
  return opts
}

async function collectPdfsRecursive(dir) {
  const out = []
  const entries = await readdir(dir, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name, 'ja'))
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await collectPdfsRecursive(full)))
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.pdf')) {
      out.push(full)
    }
  }
  return out
}

async function discoverDatasets(sampleDir) {
  const entries = await readdir(sampleDir, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name, 'ja'))
  const names = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'extra' || entry.name.startsWith('.')) continue
    const rulePath = join(sampleDir, entry.name, 'stencil-rule.json')
    if (existsSync(rulePath)) names.push(entry.name)
  }
  return names
}

async function findFormatPdf(baseDir) {
  const entries = await readdir(baseDir, { withFileTypes: true })
  const pdf = entries
    .filter(e => e.isFile() && /^format.*\.pdf$/i.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'ja'))[0]
  return pdf ? join(baseDir, pdf.name) : null
}

async function buildJobManifest(opts) {
  const sampleDir = opts.dir
  const datasetNames = opts.datasets ?? (await discoverDatasets(sampleDir))
  const jobs = []
  for (const name of datasetNames) {
    if (name === 'extra') continue
    const baseDir = join(sampleDir, name)
    const rulePath = join(baseDir, 'stencil-rule.json')
    const formatPath = await findFormatPdf(baseDir)
    if (!existsSync(rulePath) || !formatPath) {
      throw new Error(`Dataset "${name}" is missing stencil-rule.json or format*.pdf in ${baseDir}`)
    }
    const rule = JSON.parse(await readFile(rulePath, 'utf8'))
    const files = [
      {
        relPath: relative(sampleDir, formatPath).split(sep).join('/'),
        isFormat: true,
        group: 'format',
      },
    ]

    if (!opts.formatOnly) {
      const entries = await readdir(baseDir, { withFileTypes: true })
      entries.sort((a, b) => a.name.localeCompare(b.name, 'ja'))
      const corpusFiles = []
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name === 'fixtures' || entry.name.startsWith('.')) continue
        if (opts.year && entry.name !== opts.year) continue
        const pdfs = await collectPdfsRecursive(join(baseDir, entry.name))
        for (const p of pdfs) {
          corpusFiles.push({
            relPath: relative(sampleDir, p).split(sep).join('/'),
            isFormat: false,
            group: entry.name,
          })
        }
      }
      const sliced = opts.limit ? corpusFiles.slice(0, opts.limit) : corpusFiles
      files.push(...sliced)
    }

    jobs.push({ name, rule, files })
  }
  return jobs
}

function runnerHtml() {
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <title>PDFStencil Sample Corpus Runner</title>
  <link rel="stylesheet" href="/src/style.css">
</head>
<body>
  <main style="padding:16px">
    <h1>Sample Corpus Runner</h1>
    <pre id="log">Starting...</pre>
  </main>
  <script type="module">
    import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
    import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
    import { extractPageInput } from '/src/renderPage.js'
    import { buildLayout } from '/src/layout/index.js'
    import { evaluateComputed, evaluateStencil, evaluateValidations } from '/src/stencil.js'

    GlobalWorkerOptions.workerSrc = workerUrl
    const assets = new URL('/node_modules/pdfjs-dist/', document.baseURI).href
    const logEl = document.getElementById('log')
    const post = (url, payload) => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })

    async function evaluatePdf(relPath, rule) {
      const t0 = performance.now()
      const res = await fetch('/__sample/' + encodeURI(relPath))
      if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + relPath)
      const data = await res.arrayBuffer()
      const task = getDocument({
        data,
        fontExtraProperties: true,
        cMapUrl: assets + 'cmaps/',
        cMapPacked: true,
        standardFontDataUrl: assets + 'standard_fonts/',
        wasmUrl: assets + 'wasm/',
        iccUrl: assets + 'iccs/',
      })
      const pdf = await task.promise
      try {
        const pageRoots = new Map()
        const gridSize = Number.isFinite(rule.gridSize) ? rule.gridSize : 0
        for (let p = 1; p <= pdf.numPages; p++) {
          const page = await pdf.getPage(p)
          const input = await extractPageInput(page)
          const built = buildLayout(input.strings, input.graphics, input.viewport, input.pageNumber, { gridSize })
          pageRoots.set(p, built)
          page.cleanup()
        }
        const extracted = evaluateStencil(rule, pageRoots, pdf.numPages)
        const evaluated = await evaluateComputed(extracted, rule.computed)
        const validations = await evaluateValidations(evaluated, rule.validations)
        return {
          numPages: pdf.numPages,
          durationMs: Math.round(performance.now() - t0),
          evaluated,
          validations,
        }
      } finally {
        await task.destroy()
      }
    }

    async function run() {
      const jobs = await (await fetch('/__jobs')).json()
      for (const job of jobs) {
        for (let i = 0; i < job.files.length; i++) {
          const file = job.files[i]
          logEl.textContent = job.name + ' (' + (i + 1) + '/' + job.files.length + '): ' + file.relPath
          try {
            const out = await evaluatePdf(file.relPath, job.rule)
            await post('/__result', {
              dataset: job.name,
              relPath: file.relPath,
              isFormat: file.isFormat,
              group: file.group,
              ok: true,
              ...out,
            })
          } catch (err) {
            await post('/__result', {
              dataset: job.name,
              relPath: file.relPath,
              isFormat: file.isFormat,
              group: file.group,
              ok: false,
              error: err?.message || String(err),
            })
          }
        }
      }
      await post('/__done', { ok: true })
      logEl.textContent = 'DONE'
    }

    run().catch(async err => {
      await post('/__fatal', { error: err?.stack || String(err) })
    })
  </script>
</body>
</html>`
}

function truncateValue(v) {
  if (typeof v === 'string') return v.length > 60 ? v.slice(0, 60) + '…' : v
  if (Array.isArray(v)) return v.map(truncateValue)
  if (v && typeof v === 'object') {
    const out = {}
    for (const [k, val] of Object.entries(v)) out[k] = truncateValue(val)
    return out
  }
  return v
}

function summarizeScalarFields(evaluated) {
  if (!evaluated || typeof evaluated !== 'object') return {}
  const out = {}
  for (const [k, v] of Object.entries(evaluated)) {
    if (Array.isArray(v)) continue
    out[k] = truncateValue(v)
  }
  return out
}

function countNonNullLeaves(obj) {
  if (obj == null) return { total: 1, nonNull: 0 }
  if (typeof obj !== 'object' || Array.isArray(obj)) return { total: 1, nonNull: 1 }
  let total = 0
  let nonNull = 0
  for (const v of Object.values(obj)) {
    const sub = countNonNullLeaves(v)
    total += sub.total
    nonNull += sub.nonNull
  }
  return { total, nonNull }
}

function collectNullKeys(obj, prefix = '') {
  if (obj == null) return [prefix || '(root)']
  if (typeof obj !== 'object' || Array.isArray(obj)) return []
  const out = []
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v == null) out.push(key)
    else if (typeof v === 'object' && !Array.isArray(v)) out.push(...collectNullKeys(v, key))
  }
  return out
}

function isExpectedZeroItems(evaluated) {
  const sales = evaluated?.['週ごとの概要']?.['売り上げ']
  return sales === 0
}

function printReport(jobs, results) {
  let hasFailure = false
  for (const job of jobs) {
    const list = results.filter(r => r.dataset === job.name)
    const formatRes = list.find(r => r.isFormat)
    const corpusList = list.filter(r => !r.isFormat)

    console.log('\n============================================================')
    console.log(`Dataset: ${job.name} (gridSize=${job.rule.gridSize ?? 0}pt, files=${list.length})`)
    console.log('============================================================')

    if (!formatRes || !formatRes.ok) {
      hasFailure = true
      console.log(`FAIL [format] ${formatRes?.relPath ?? `format-${job.name}.pdf`}: ${formatRes?.error ?? 'no result'}`)
    } else {
      const items = Array.isArray(formatRes.evaluated?.items) ? formatRes.evaluated.items : []
      const scalars = summarizeScalarFields(formatRes.evaluated)
      const valList = Array.isArray(formatRes.validations) ? formatRes.validations : []
      const valFailed = valList.filter(v => !v.ok)
      const status = items.length > 0 && valFailed.length === 0 ? 'PASS' : 'WARN'
      if (items.length === 0 || valFailed.length > 0) hasFailure = true
      console.log(`${status} [format] ${formatRes.relPath} (${formatRes.numPages}p, ${formatRes.durationMs}ms) -> items: ${items.length}件`)
      if (valList.length) {
        console.log('  validations:', valList.map(v => `${v.ok ? 'PASS' : 'FAIL'}(${v.label}${v.error ? `: ${v.error}` : ''})`).join(', '))
      }
      if (Object.keys(scalars).length) {
        console.log('  概要フィールド:', JSON.stringify(scalars))
      }
      if (items.length) {
        console.log('  先頭行:', JSON.stringify(items[0]))
        if (items.length > 1) console.log('  末尾行:', JSON.stringify(items.at(-1)))
      }
    }

    if (!corpusList.length) continue

    const byGroup = new Map()
    for (const r of corpusList) {
      if (!byGroup.has(r.group)) byGroup.set(r.group, [])
      byGroup.get(r.group).push(r)
    }

    const hasValidations = Boolean(job.rule.validations && (Array.isArray(job.rule.validations) ? job.rule.validations.length : Object.keys(job.rule.validations).length))
    let totalOk = 0
    let totalErr = 0
    let totalZeroItems = 0
    let totalExpectedZero = 0
    let totalValFail = 0
    let totalItems = 0
    const zeroFiles = []
    const valFailByGroup = []
    const errFiles = []

    console.log('\n  年別サマリー:')
    const lowScalarByGroup = []
    for (const [group, itemsInGroup] of byGroup.entries()) {
      let ok = 0
      let err = 0
      let zero = 0
      let expectedZero = 0
      let valFail = 0
      let rowSum = 0
      let scalarFilled = 0
      let scalarTotal = 0
      const ranked = []
      const groupValFails = []
      for (const r of itemsInGroup) {
        if (!r.ok) {
          err++
          errFiles.push(r)
          continue
        }
        ok++
        const rows = Array.isArray(r.evaluated?.items) ? r.evaluated.items : []
        rowSum += rows.length
        if (rows.length === 0) {
          if (isExpectedZeroItems(r.evaluated)) {
            expectedZero++
          } else {
            zero++
            zeroFiles.push(r)
          }
        }
        const failedVals = (r.validations ?? []).filter(v => !v.ok)
        if (failedVals.length) {
          valFail++
          groupValFails.push({ relPath: r.relPath, numPages: r.numPages, failedVals })
        }
        const scalars = summarizeScalarFields(r.evaluated)
        const s = countNonNullLeaves(scalars)
        scalarFilled += s.nonNull
        scalarTotal += s.total
        if (s.total > 0 && s.nonNull < s.total) {
          ranked.push({
            relPath: r.relPath,
            numPages: r.numPages,
            ratio: s.nonNull / s.total,
            nonNull: s.nonNull,
            total: s.total,
            nullKeys: collectNullKeys(scalars),
          })
        }
      }
      ranked.sort((a, b) => a.ratio - b.ratio || a.relPath.localeCompare(b.relPath, 'ja'))
      if (ranked.length) lowScalarByGroup.push([group, ranked.slice(0, 3)])
      if (groupValFails.length) valFailByGroup.push([group, groupValFails.slice(0, 3), groupValFails.length])
      totalOk += ok
      totalErr += err
      totalZeroItems += zero
      totalExpectedZero += expectedZero
      totalValFail += valFail
      totalItems += rowSum
      const avgRows = ok ? (rowSum / ok).toFixed(1) : '0.0'
      const scalarPct = scalarTotal ? `${Math.round((100 * scalarFilled) / scalarTotal)}%` : '-'
      const zeroNote = expectedZero ? `異常0件=${zero} (売上0=${expectedZero})` : `異常0件=${zero}`
      const valNote = hasValidations ? `, valFail=${valFail}` : ''
      console.log(
        `    ${group}: ${itemsInGroup.length}件 | OK=${ok}, ERR=${err}, ${zeroNote}${valNote} | items合計=${rowSum} (平均${avgRows}) | 概要取得率=${scalarPct}`
      )
    }

    if (lowScalarByGroup.length) {
      console.log('\n  概要取得率が低いファイル (各年最大3件):')
      for (const [group, top] of lowScalarByGroup) {
        console.log(`    [${group}]`)
        for (const item of top) {
          const pct = Math.round(item.ratio * 100)
          console.log(`      - ${item.relPath} (${item.numPages}p) ${item.nonNull}/${item.total} (${pct}%) null: ${item.nullKeys.join(', ')}`)
        }
      }
    }

    const totalValNote = hasValidations ? `, valFail=${totalValFail}` : ''
    console.log(
      `\n  合計: ${corpusList.length}件 | OK=${totalOk}, ERR=${totalErr}, 異常0件=${totalZeroItems} (売上0=${totalExpectedZero})${totalValNote} | 抽出items総数=${totalItems}`
    )

    if (errFiles.length) {
      hasFailure = true
      console.log('  エラー一覧 (最大10件):')
      for (const r of errFiles.slice(0, 10)) {
        console.log(`    - ${r.relPath}: ${r.error}`)
      }
    }
    if (valFailByGroup.length) {
      console.log('\n  validation失敗ファイル (各年最大3件):')
      for (const [group, top, count] of valFailByGroup) {
        console.log(`    [${group}] (${count}件中 ${top.length}件表示)`)
        for (const item of top) {
          const names = item.failedVals.map(v => v.error ? `${v.label} [ERR: ${v.error}]` : v.label).join(' / ')
          console.log(`      - ${item.relPath} (${item.numPages}p): ${names}`)
        }
      }
    }
    if (zeroFiles.length) {
      console.log(`  異常0件のファイル (${zeroFiles.length}件、最大15件表示):`)
      for (const r of zeroFiles.slice(0, 15)) {
        const sales = r.evaluated?.['週ごとの概要']?.['売り上げ']
        console.log(`    - ${r.relPath} (${r.numPages}p, 売り上げ=${sales ?? 'null'})`)
      }
    }
  }
  return hasFailure
}

const opts = parseArgs(process.argv.slice(2))
if (!existsSync(opts.dir)) {
  console.log(`SKIP: sample directory not found (${opts.dir})`)
  console.log('Usage: npm run test:sample -- --dir=<sample-dir> [--dataset=a,b] [--format-only]')
  process.exit(0)
}
const jobs = await buildJobManifest(opts)
if (!jobs.length) {
  console.log(`SKIP: no datasets with stencil-rule.json found in ${opts.dir}`)
  process.exit(0)
}
const totalFiles = jobs.reduce((sum, j) => sum + j.files.length, 0)
console.log(`Running sample corpus test: dir=${opts.dir}, datasets=[${jobs.map(j => j.name).join(', ')}], totalFiles=${totalFiles}`)

const results = []
let browserProc = null
let userDataDir = null
let finished = false

async function shutdown(code = 0) {
  if (finished) return
  finished = true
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
  logLevel: 'silent',
  server: { host: '127.0.0.1', port: 0 },
  plugins: [
    {
      name: 'pdfstencil-sample-corpus',
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          if (req.url === '/__runner.html') {
            const html = await server.transformIndexHtml(req.url, runnerHtml())
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            res.end(html)
            return
          }
          if (req.url?.startsWith('/__sample/')) {
            const rel = decodeURI(req.url.slice('/__sample/'.length))
            const filePath = resolve(opts.dir, rel)
            if (!filePath.startsWith(resolve(opts.dir))) {
              res.statusCode = 403
              res.end('Forbidden')
              return
            }
            const data = await readFile(filePath)
            res.setHeader('Content-Type', 'application/pdf')
            res.end(data)
            return
          }
          if (req.url === '/__jobs') {
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify(jobs))
            return
          }
          if (req.url === '/__result' && req.method === 'POST') {
            const chunks = []
            for await (const c of req) chunks.push(c)
            const entry = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            results.push(entry)
            if (results.length % 25 === 0 || results.length === totalFiles) {
              console.log(`  progress: ${results.length} / ${totalFiles}`)
            }
            res.end('ok')
            return
          }
          if (req.url === '/__done' && req.method === 'POST') {
            res.end('ok')
            const hasFailure = printReport(jobs, results)
            setTimeout(() => shutdown(hasFailure ? 1 : 0), 100)
            return
          }
          if (req.url === '/__fatal' && req.method === 'POST') {
            const chunks = []
            for await (const c of req) chunks.push(c)
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            console.error('Fatal runner error:', payload.error)
            res.end('ok')
            setTimeout(() => shutdown(1), 100)
            return
          }
          next()
        })
      },
    },
  ],
})

await vite.listen()
const address = vite.httpServer.address()
const port = typeof address === 'object' && address ? address.port : 5175
const url = `http://127.0.0.1:${port}/__runner.html`

const browserCandidates = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]
const browserPath = browserCandidates.find(p => existsSync(p))
if (!browserPath) {
  console.error('Chrome / Edge executable not found.')
  await shutdown(1)
}

userDataDir = join(tmpdir(), `pdfstencil-sample-test-${Date.now()}`)
browserProc = spawn(browserPath, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  `--user-data-dir=${userDataDir}`,
  url,
], { stdio: 'ignore' })

setTimeout(() => {
  console.error(`Timed out after ${opts.timeoutSec}s (${results.length}/${totalFiles} completed)`)
  printReport(jobs, results)
  shutdown(1)
}, opts.timeoutSec * 1000).unref()

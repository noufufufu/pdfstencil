import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'

const PDFJS_VERSION = '6.5.438'
const CDN_BASE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/`
const WORKER_URL = `${CDN_BASE}build/pdf.worker.min.mjs`

let workerReadyPromise = null

async function ensureWorker() {
  if (workerReadyPromise) return workerReadyPromise
  workerReadyPromise = (async () => {
    try {
      const res = await fetch(WORKER_URL)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const blob = new Blob([await res.text()], { type: 'text/javascript' })
      GlobalWorkerOptions.workerSrc = URL.createObjectURL(blob)
    } catch {
      GlobalWorkerOptions.workerSrc = WORKER_URL
    }
  })()
  return workerReadyPromise
}

export async function openPdfDocument(data, password) {
  await ensureWorker()
  const task = getDocument({
    data,
    password,
    fontExtraProperties: true,
    cMapUrl: `${CDN_BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${CDN_BASE}standard_fonts/`,
    wasmUrl: `${CDN_BASE}wasm/`,
    iccUrl: `${CDN_BASE}iccs/`,
  })
  return await task.promise
}

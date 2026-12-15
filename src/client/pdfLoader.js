import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = workerUrl
const assets = new URL(import.meta.env.BASE_URL + 'pdf-assets/', document.baseURI).href

export async function openPdfDocument(data, password) {
  const task = getDocument({
    data,
    password,
    fontExtraProperties: true,
    cMapUrl: assets + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assets + 'standard_fonts/',
    wasmUrl: assets + 'wasm/',
    iccUrl: assets + 'iccs/',
  })
  return await task.promise
}

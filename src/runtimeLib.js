import { extractPageInput } from './renderPage.js'
import { buildLayout } from './layout/index.js'
import {
  NO_MATCH,
  evaluateComputed,
  evaluateStencil,
  evaluateTransform,
  evaluateValidations,
  normalizeTableRows,
  parseDateToMs,
  toCsv,
} from './stencil.js'
import {
  buildCombinedExport,
  collectColumns,
  rowsToCsv,
  sanitizeFileName,
  scoreRuleMatch,
} from './client/csvExport.js'

export {
  NO_MATCH,
  buildCombinedExport,
  buildLayout,
  collectColumns,
  evaluateComputed,
  evaluateStencil,
  evaluateTransform,
  evaluateValidations,
  extractPageInput,
  normalizeTableRows,
  parseDateToMs,
  rowsToCsv,
  sanitizeFileName,
  scoreRuleMatch,
  toCsv,
}

function isPdfDocument(value) {
  return value !== null && typeof value === 'object' && typeof value.getPage === 'function'
}

/**
 * pdfjs-dist の PDFDocumentProxy から全ページの生プリミティブを抽出する。
 * 複数ページを並列度制限付きで並列取得する。
 */
export async function extractPdfInputs(doc, { signal, concurrency = 4 } = {}) {
  const numPages = doc.numPages
  if (!numPages) return []
  const rawInputs = new Array(numPages)
  const limit = Math.max(1, Math.min(concurrency, numPages))
  let nextPage = 1
  const worker = async () => {
    while (nextPage <= numPages) {
      signal?.throwIfAborted()
      const p = nextPage++
      const page = await doc.getPage(p)
      try {
        rawInputs[p - 1] = await extractPageInput(page, signal)
      } finally {
        page.cleanup()
      }
    }
  }
  await Promise.all(Array.from({ length: limit }, worker))
  return rawInputs
}

/**
 * ページごとの生プリミティブ配列から、レイアウト木 Map<pageNumber, root> を構築する。
 */
export function buildPageLayouts(rawInputs, { gridSize = 0 } = {}) {
  const key = Number(gridSize ?? 0)
  const roots = new Map()
  for (const input of rawInputs) {
    roots.set(
      input.pageNumber,
      buildLayout(input.strings, input.graphics, input.viewport, input.pageNumber, { gridSize: key })
    )
  }
  return roots
}

/**
 * 単一の stencil ルールを実行し、抽出・computed・validations・transform 結果を返す。
 *
 * @param {object | Array} input PDFDocumentProxy または extractPdfInputs() の戻り値
 * @param {object} rule stencil-rule.json オブジェクト
 * @param {{ signal?: AbortSignal, totalPages?: number }} options
 */
export async function runStencil(input, rule, { signal, totalPages } = {}) {
  const rawInputs = isPdfDocument(input) ? await extractPdfInputs(input, { signal }) : input
  const pageCount = totalPages ?? (isPdfDocument(input) ? input.numPages : rawInputs.length)
  const pageRoots = buildPageLayouts(rawInputs, { gridSize: rule?.gridSize ?? 0 })

  const rawExtracted = evaluateStencil(rule, pageRoots, pageCount)
  const extracted = await evaluateComputed(rawExtracted, rule?.computed)
  const validations = await evaluateValidations(extracted, rule?.validations)
  const score = scoreRuleMatch(extracted, validations)
  const transformed = rule?.transform
    ? await evaluateTransform(extracted, rule.transform)
    : null

  return {
    pageCount,
    extracted,
    transformed,
    validations,
    score,
  }
}

/**
 * 複数ルール候補から最もマッチするルールを自動選択して実行する。
 * 同じ gridSize のレイアウト木はキャッシュして使い回す。
 *
 * @param {object | Array} input PDFDocumentProxy または extractPdfInputs() の戻り値
 * @param {Array<{ id?: string, rule: object } | object>} candidates
 * @param {{ signal?: AbortSignal, totalPages?: number, minScore?: number }} options
 */
export async function runBestStencil(input, candidates, { signal, totalPages, minScore = 0 } = {}) {
  const rawInputs = isPdfDocument(input) ? await extractPdfInputs(input, { signal }) : input
  const pageCount = totalPages ?? (isPdfDocument(input) ? input.numPages : rawInputs.length)
  const layoutCache = new Map()

  const getPageRoots = gridSize => {
    const key = Number(gridSize ?? 0)
    if (!layoutCache.has(key)) {
      layoutCache.set(key, buildPageLayouts(rawInputs, { gridSize: key }))
    }
    return layoutCache.get(key)
  }

  let best = null
  for (let i = 0; i < candidates.length; i++) {
    const entry = candidates[i]
    const rule = entry?.rule ?? entry
    const ruleId = entry?.id ?? rule?.id ?? String(i)
    const pageRoots = getPageRoots(rule?.gridSize ?? 0)
    const rawExtracted = evaluateStencil(rule, pageRoots, pageCount)
    const extracted = await evaluateComputed(rawExtracted, rule?.computed)
    const validations = await evaluateValidations(extracted, rule?.validations)
    const score = scoreRuleMatch(extracted, validations)

    if (!best || score > best.score) {
      best = { ruleId, rule, extracted, validations, score }
    }
  }

  if (!best || best.score <= minScore) {
    return null
  }

  const transformed = best.rule?.transform
    ? await evaluateTransform(best.extracted, best.rule.transform)
    : null

  return {
    ruleId: best.ruleId,
    rule: best.rule,
    pageCount,
    extracted: best.extracted,
    transformed,
    validations: best.validations,
    score: best.score,
  }
}

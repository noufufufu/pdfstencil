import { compileJsonata, evaluateComputed, evaluateTransform, parseDateToMs } from './jsonataHelpers.js'
import { createDocumentRoot, matchesNode, nodeText, selectNodes } from './treeQuery.js'
import { parseTypedValue } from './layout/valueType.js'

export { evaluateComputed, evaluateTransform, parseDateToMs }

export const NO_MATCH = Symbol('NO_MATCH')

export function createEmptyStencil(gridSize = 0) {
  return {
    version: 2,
    gridSize,
    root: {
      kind: 'properties',
      properties: {},
    },
    transform: '',
  }
}

function inferKind(expr) {
  if (!expr || typeof expr !== 'object') return null
  if (expr.kind) return expr.kind
  if ('value-of' in expr || 'valueOf' in expr) return 'value-of'
  if ('apply-as-array' in expr) return 'apply-as-array'
  if ('apply-as-properties' in expr) return 'apply-as-properties'
  if ('properties' in expr) return 'properties'
  return null
}

function isRequired(exprOrList) {
  if (Array.isArray(exprOrList)) {
    return exprOrList.some(item => Boolean(item?.required))
  }
  return Boolean(exprOrList?.required)
}

const REGEXP_CACHE_LIMIT = 512
const regexpCache = new Map()

function compileRegexp(pattern) {
  if (!pattern) return null
  if (pattern instanceof RegExp) return pattern
  const key = String(pattern)
  if (regexpCache.has(key)) return regexpCache.get(key)
  let compiled = null
  try {
    compiled = new RegExp(key)
  } catch {
    compiled = null
  }
  if (regexpCache.size >= REGEXP_CACHE_LIMIT) {
    regexpCache.delete(regexpCache.keys().next().value)
  }
  regexpCache.set(key, compiled)
  return compiled
}

function extractValueOf(contextNode, expr, ctx) {
  const selectPath = expr.select ?? expr['value-of'] ?? expr.valueOf ?? '.'
  const targets = selectNodes(contextNode, selectPath, ctx)
  if (!targets.length) return NO_MATCH

  const rawText = targets.map(nodeText).filter(Boolean).join(' ').trim()
  if (!rawText) return NO_MATCH

  let extracted = rawText
  if (expr.regexp) {
    const re = compileRegexp(expr.regexp)
    if (!re) return NO_MATCH
    const match = re.exec(rawText)
    if (!match) return NO_MATCH
    extracted = match.length > 1 && match[1] !== undefined ? match[1] : match[0]
    if (!String(extracted).trim()) return NO_MATCH
  }

  return parseTypedValue(extracted, expr.type)
}

function evaluateTemplates(node, templates, ctx) {
  const list = Array.isArray(templates) ? templates : (templates ? [templates] : [])
  for (const tpl of list) {
    const value = evaluateSingle(node, tpl, ctx)
    if (value !== NO_MATCH) return value
  }
  return NO_MATCH
}

function evaluateSingle(contextNode, expr, ctx) {
  if (!expr || typeof expr !== 'object') return NO_MATCH
  if (expr.match && !matchesNode(contextNode, expr.match, ctx)) return NO_MATCH

  const kind = inferKind(expr)

  if (kind === 'value-of') {
    return extractValueOf(contextNode, expr, ctx)
  }

  if (kind === 'properties') {
    const props = expr.properties ?? {}
    const out = {}
    for (const [key, def] of Object.entries(props)) {
      const value = evaluateExpr(contextNode, def, ctx)
      if (value === NO_MATCH) {
        if (isRequired(def)) return NO_MATCH
        out[key] = null
      } else {
        out[key] = value
      }
    }
    return out
  }

  if (kind === 'apply-as-array') {
    const selectPath = expr.select ?? expr['apply-as-array'] ?? '.'
    const nodes = selectNodes(contextNode, selectPath, ctx)
    const skipSet = new Set(expr.skip ?? [])
    const items = []
    for (let i = 0; i < nodes.length; i++) {
      if (skipSet.has(i + 1)) continue
      const value = evaluateTemplates(nodes[i], expr.templates, ctx)
      if (value !== NO_MATCH) items.push(value)
    }
    if (!items.length && expr.required) return NO_MATCH
    return items
  }

  if (kind === 'apply-as-properties') {
    const selectPath = expr.select ?? expr['apply-as-properties'] ?? '.'
    const nodes = selectNodes(contextNode, selectPath, ctx)
    const merged = {}
    let matchedCount = 0
    for (const node of nodes) {
      const value = evaluateTemplates(node, expr.templates, ctx)
      if (value !== NO_MATCH && value !== null && typeof value === 'object' && !Array.isArray(value)) {
        Object.assign(merged, value)
        matchedCount++
      }
    }
    if (!matchedCount) return NO_MATCH
    return merged
  }

  return NO_MATCH
}

export function evaluateExpr(contextNode, exprOrList, ctx) {
  if (Array.isArray(exprOrList)) {
    for (const candidate of exprOrList) {
      const value = evaluateSingle(contextNode, candidate, ctx)
      if (value !== NO_MATCH) return value
    }
    return NO_MATCH
  }
  return evaluateSingle(contextNode, exprOrList, ctx)
}

export function evaluateStencil(stencil, pageRoots, totalPages) {
  if (!stencil?.root) return null
  const docRoot = createDocumentRoot(pageRoots, totalPages)
  const ctx = { docRoot, totalPages: docRoot.totalPages }
  const result = evaluateExpr(docRoot, stencil.root, ctx)
  return result === NO_MATCH ? null : result
}

async function evalValidationNode(data, node, results) {
  if (!node) return
  if (Array.isArray(node)) {
    for (const item of node) {
      if (typeof item === 'string') {
        const expr = item.trim()
        if (expr) await evalValidationLeaf(data, expr, expr, results)
      } else if (item && typeof item === 'object') {
        if ('expr' in item) {
          const expr = String(item.expr ?? '').trim()
          if (!expr) continue
          const label = String(item.label ?? item.name ?? '').trim() || expr
          await evalValidationLeaf(data, expr, label, results)
        } else {
          await evalValidationNode(data, item, results)
        }
      }
    }
    return
  }
  if (typeof node === 'object') {
    for (const [rawExpr, val] of Object.entries(node)) {
      const expr = String(rawExpr ?? '').trim()
      if (!expr) continue
      if (val && typeof val === 'object') {
        // ブロック（ガード条件）：式が truthy のときのみ内側を再帰評価する
        try {
          const cond = await compileJsonata(expr).evaluate(data)
          if (Boolean(cond)) {
            await evalValidationNode(data, val, results)
          }
        } catch (e) {
          results.push({ expr, label: expr, ok: false, value: undefined, error: e?.message ?? String(e) })
        }
      } else {
        const label = String(val ?? '').trim() || expr
        await evalValidationLeaf(data, expr, label, results)
      }
    }
  }
}

async function evalValidationLeaf(data, expr, label, results) {
  try {
    const value = await compileJsonata(expr).evaluate(data)
    results.push({ expr, label, ok: Boolean(value), value })
  } catch (e) {
    results.push({ expr, label, ok: false, value: undefined, error: e?.message ?? String(e) })
  }
}

export async function evaluateValidations(data, validations) {
  if (!validations) return []
  const results = []
  await evalValidationNode(data, validations, results)
  return results
}

export function normalizeTableRows(value) {
  if (value === null || value === undefined) return { headers: [], rows: [] }
  const list = Array.isArray(value) ? value : [value]
  if (!list.length) return { headers: [], rows: [] }

  // 2次元配列（配列の配列）
  if (list.every(item => Array.isArray(item))) {
    return { headers: null, rows: list }
  }

  // オブジェクト配列
  if (list.some(item => item !== null && typeof item === 'object' && !Array.isArray(item))) {
    const headers = []
    const seen = new Set()
    for (const item of list) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        for (const key of Object.keys(item)) {
          if (!seen.has(key)) {
            seen.add(key)
            headers.push(key)
          }
        }
      }
    }
    const rows = list.map(item =>
      headers.map(key => (item && typeof item === 'object' ? item[key] ?? '' : ''))
    )
    return { headers, rows }
  }

  // スカラー配列
  return { headers: ['value'], rows: list.map(v => [v]) }
}

function escapeCsvCell(val) {
  if (val === null || val === undefined) return ''
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val)
  if (/[",\r\n]/.test(str)) {
    return '"' + str.replace(/"/g, '""') + '"'
  }
  return str
}

export function toCsv(value) {
  const { headers, rows } = normalizeTableRows(value)
  const lines = []
  if (headers?.length) {
    lines.push(headers.map(escapeCsvCell).join(','))
  }
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','))
  }
  return lines.join('\r\n')
}

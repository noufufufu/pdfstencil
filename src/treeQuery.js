export function indexTree(root) {
  const flat = []
  const meta = new Map()
  if (!root) return { flat, meta }

  function walk(node, parent = null) {
    const start = flat.length
    flat.push(node)
    for (const child of node.children ?? []) walk(child, node)
    meta.set(node, { parent, start, end: flat.length - 1 })
  }
  walk(root)
  return { flat, meta }
}

const STRUCTURAL_KINDS = new Set(['page', 'table', 'tr', 'td', 'repeat', 'group'])

export function nodeTag(node) {
  if (STRUCTURAL_KINDS.has(node.kind)) return node.kind
  if (node.layout) return String(node.layout).toLowerCase()
  return node.kind === 'string' && node.valueType ? node.valueType : node.kind
}

function pageNumberOf(node, docRoot = null) {
  if (!node || node.kind !== 'page') return null
  if (Number.isInteger(node.pageNumber) && node.pageNumber > 0) return node.pageNumber
  const mapped = docRoot?.pageNumbers?.get(node)
  if (Number.isInteger(mapped) && mapped > 0) return mapped
  const match = /^(\d+)/.exec(String(node.label ?? ''))
  return match ? Number(match[1]) : null
}

export function normalizePagePath(path) {
  return path ? path.replace(/^\/page#\d+(?=\/|$)/, '/page') : ''
}

export function findByPath(root, path) {
  if (!root || !path) return null
  const parts = path.split('/').filter(Boolean)
  if (!parts.length) return null
  const [first, ...rest] = parts
  const firstMatch = /^([^[\]#]+)(?:#\d+)?(?:\[(\d+)\])?$/.exec(first)
  if (!firstMatch || nodeTag(root) !== firstMatch[1]) return null
  let current = root
  for (const part of rest) {
    const match = /^([^[\]]+)(?:\[(\d+)\])?$/.exec(part)
    if (!match) return null
    const tag = match[1]
    const position = match[2] ? Number(match[2]) : 1
    const matches = (current.children ?? []).filter(child => nodeTag(child) === tag)
    current = matches[position - 1]
    if (!current) return null
  }
  return current
}

export function nodeText(node) {
  if (!node) return ''
  if (node.kind === 'string') return node.label ?? ''
  const parts = []
  function collect(current) {
    if (current.kind === 'string') {
      if (current.label) parts.push(current.label)
      return
    }
    for (const child of current.children ?? []) collect(child)
  }
  collect(node)
  return parts.join(' ').trim()
}

export function absolutePath(index, node, fallbackPageNumber = null) {
  if (!index || !node || !index.meta.has(node)) return ''
  const segments = []
  let current = node
  while (current) {
    const info = index.meta.get(current)
    const parent = info?.parent
    const tag = nodeTag(current)
    if (!parent) {
      const pageNum = pageNumberOf(current) ?? (Number.isInteger(fallbackPageNumber) && fallbackPageNumber > 0 ? fallbackPageNumber : null)
      segments.push(pageNum ? `${tag}#${pageNum}` : tag)
      break
    }
    const siblings = (parent.children ?? []).filter(child => nodeTag(child) === tag)
    const suffix = siblings.length > 1 ? '[' + (siblings.indexOf(current) + 1) + ']' : ''
    segments.push(tag + suffix)
    current = parent
  }
  return '/' + segments.reverse().join('/')
}

export function ancestorIds(index, node) {
  const ids = new Set()
  if (!index || !node) return ids
  let current = index.meta.get(node)?.parent
  while (current) {
    ids.add(current.id)
    current = index.meta.get(current)?.parent
  }
  return ids
}

export function ancestorChain(index, node, fallbackPageNumber = null) {
  const chain = []
  if (!index || !node || !index.meta.has(node)) return chain
  let current = node
  while (current) {
    chain.push({
      node: current,
      path: absolutePath(index, current, fallbackPageNumber),
      text: nodeText(current),
    })
    current = index.meta.get(current)?.parent
  }
  return chain
}

export function findStringAtPoint(index, x, y, padding = 2) {
  if (!index) return null
  let best = null
  let bestArea = Infinity
  for (const node of index.flat) {
    if (node.kind !== 'string' || !node.label?.trim()) continue
    if (x >= node.left && x <= node.right && y >= node.top && y <= node.bottom) {
      const area = (node.right - node.left) * (node.bottom - node.top)
      if (area < bestArea) {
        best = node
        bestArea = area
      }
    }
  }
  if (best || !padding) return best
  for (const node of index.flat) {
    if (node.kind !== 'string' || !node.label?.trim()) continue
    if (x >= node.left - padding && x <= node.right + padding &&
        y >= node.top - padding && y <= node.bottom + padding) {
      const area = (node.right - node.left) * (node.bottom - node.top)
      if (area < bestArea) {
        best = node
        bestArea = area
      }
    }
  }
  return best
}

export function precedingString(index, node) {
  if (!index || !node) return null
  const target = index.meta.get(node)
  if (!target) return null
  for (let i = target.start - 1; i >= 0; i--) {
    const candidate = index.flat[i]
    const info = index.meta.get(candidate)
    if (info.end >= target.start) continue
    if (candidate.kind === 'string' && candidate.label?.trim()) return candidate
  }
  return null
}

function parsePageToken(token, total) {
  const cleaned = token.trim().toLowerCase()
  if (!cleaned) return null
  if (cleaned === 'end' || cleaned === 'last') return total
  const endOffset = /^(?:end|last)\s*-\s*(\d+)$/.exec(cleaned)
  if (endOffset) return total - Number(endOffset[1])
  const num = Number(cleaned)
  if (!Number.isInteger(num) || num === 0) return null
  return num > 0 ? num : total + 1 + num
}

export function resolvePageSpec(spec, total) {
  if (!total || total < 1) return []
  const raw = String(spec ?? '').trim()
  if (!raw || raw.toLowerCase() === 'all' || raw === '*') {
    return Array.from({ length: total }, (_, i) => i + 1)
  }
  const pages = []
  const seen = new Set()
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    if (trimmed.includes('..')) {
      const [startToken, endToken] = trimmed.split('..', 2)
      const start = startToken.trim() ? parsePageToken(startToken, total) : 1
      const end = endToken.trim() ? parsePageToken(endToken, total) : total
      if (start === null || end === null) continue
      const from = Math.max(1, start)
      const to = Math.min(total, end)
      if (from > to) continue
      for (let p = from; p <= to; p++) {
        if (!seen.has(p)) {
          seen.add(p)
          pages.push(p)
        }
      }
    } else {
      const p = parsePageToken(trimmed, total)
      if (p !== null && p >= 1 && p <= total && !seen.has(p)) {
        seen.add(p)
        pages.push(p)
      }
    }
  }
  return pages
}

export function createDocumentRoot(pageRoots, totalPages) {
  const entries = pageRoots instanceof Map
    ? [...pageRoots.entries()].sort((a, b) => a[0] - b[0])
    : (Array.isArray(pageRoots) ? pageRoots.map((root, i) => [pageNumberOf(root) ?? i + 1, root]) : [])
  const validEntries = entries.filter(([, root]) => Boolean(root))
  const children = validEntries.map(([, root]) => root)
  const pageNumbers = new Map(validEntries.map(([p, root]) => [root, p]))
  const inferredTotal = totalPages ?? (validEntries.length ? Math.max(...validEntries.map(([p]) => p)) : 0)
  return {
    id: 'document',
    kind: 'document',
    totalPages: inferredTotal,
    pageNumbers,
    children,
  }
}

const PARSE_CACHE_LIMIT = 1024
function memoizeParse(fn) {
  const cache = new Map()
  return (key) => {
    if (cache.has(key)) return cache.get(key)
    const val = fn(key)
    if (cache.size >= PARSE_CACHE_LIMIT) {
      cache.delete(cache.keys().next().value)
    }
    cache.set(key, val)
    return val
  }
}

const splitFallback = memoizeParse(function splitFallback(expr) {
  const parts = []
  let depth = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]
    if (quote) {
      if (ch === '\\') { i++; continue }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[') depth++
    else if (ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === '|' && expr[i + 1] === '|' && depth === 0) {
      const part = expr.slice(start, i).trim()
      if (part) parts.push(part)
      i++
      start = i + 1
    }
  }
  const tail = expr.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
})

const splitUnion = memoizeParse(function splitUnion(expr) {
  const parts = []
  let depth = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]
    if (quote) {
      if (ch === '\\') { i++; continue }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[') depth++
    else if (ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === '|' && expr[i + 1] !== '|' && expr[i - 1] !== '|' && depth === 0) {
      const part = expr.slice(start, i).trim()
      if (part) parts.push(part)
      start = i + 1
    }
  }
  const tail = expr.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
})

const splitPathSteps = memoizeParse(function splitPathSteps(path) {
  const steps = []
  let depth = 0
  let quote = ''
  let i = 0
  let axis = 'child'

  if (path.startsWith('//')) {
    axis = 'descendant'
    i = 2
  } else if (path.startsWith('/')) {
    i = 1
  }

  let start = i
  while (i < path.length) {
    const ch = path[i]
    if (quote) {
      if (ch === '\\') { i += 2; continue }
      if (ch === quote) quote = ''
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      i++
    } else if (ch === '[') {
      depth++
      i++
    } else if (ch === ']') {
      depth = Math.max(0, depth - 1)
      i++
    } else if (ch === '/' && depth === 0) {
      const seg = path.slice(start, i).trim()
      if (seg) steps.push({ axis, segment: seg })
      if (path[i + 1] === '/') {
        axis = 'descendant'
        i += 2
      } else {
        axis = 'child'
        i += 1
      }
      start = i
    } else {
      i++
    }
  }
  const tail = path.slice(start).trim()
  if (tail) steps.push({ axis, segment: tail })
  return steps
})

function collectDescendants(node, out = []) {
  for (const child of node.children ?? []) {
    out.push(child)
    collectDescendants(child, out)
  }
  return out
}

const parseSegment = memoizeParse(function parseSegment(segment) {
  const bracketIndex = segment.indexOf('[')
  const head = bracketIndex >= 0 ? segment.slice(0, bracketIndex) : segment
  const predicates = []
  if (bracketIndex >= 0) {
    let depth = 0
    let quote = ''
    let start = -1
    for (let i = bracketIndex; i < segment.length; i++) {
      const ch = segment[i]
      if (quote) {
        if (ch === '\\') { i++; continue }
        if (ch === quote) quote = ''
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '[') {
        if (depth === 0) start = i + 1
        depth++
      } else if (ch === ']') {
        depth--
        if (depth === 0 && start >= 0) {
          predicates.push(segment.slice(start, i).trim())
          start = -1
        }
      }
    }
  }
  const hashIndex = head.indexOf('#')
  const tag = hashIndex >= 0 ? head.slice(0, hashIndex) : head
  const pageSpec = hashIndex >= 0 ? head.slice(hashIndex + 1) : null
  return { tag, pageSpec, predicates }
})

function unquoteLiteral(raw) {
  const s = raw.trim()
  if (s.length >= 2 && ((s[0] === '"' && s.at(-1) === '"') || (s[0] === "'" && s.at(-1) === "'"))) {
    return s.slice(1, -1).replace(/\\(.)/g, '$1')
  }
  return s
}

const parseComparisonPredicate = memoizeParse(function parseComparisonPredicate(pred) {
  let depth = 0
  let quote = ''
  for (let i = 0; i < pred.length; i++) {
    const ch = pred[i]
    if (quote) {
      if (ch === '\\') { i++; continue }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[') depth++
    else if (ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === '=' && depth === 0) {
      const prev = i > 0 ? pred[i - 1] : ''
      const op = prev === '^' || prev === '$' || prev === '!' ? prev + '=' : '='
      const lhsEnd = op.length === 2 ? i - 1 : i
      const lhs = pred.slice(0, lhsEnd).trim()
      const rhs = pred.slice(i + 1).trim()
      if (!lhs) return null
      return { lhs, op, expected: unquoteLiteral(rhs) }
    }
  }
  return null
})

const docQueryCaches = new WeakMap()

function getDocCache(docRoot) {
  if (!docRoot) return null
  let cache = docQueryCaches.get(docRoot)
  if (!cache) {
    cache = { absPaths: new Map(), absPreds: new Map(), nodeTexts: new WeakMap() }
    docQueryCaches.set(docRoot, cache)
  }
  return cache
}

function cachedNodeText(node, ctx) {
  if (!node) return ''
  if (node.kind === 'string') return node.label ?? ''
  const map = ctx?.cache?.nodeTexts
  if (map && map.has(node)) return map.get(node)
  const text = nodeText(node)
  if (map) map.set(node, text)
  return text
}

function isAbsoluteExpr(expr) {
  return expr.startsWith('/') && !expr.startsWith('//')
}

function matchesFilterPredicate(node, pred, ctx) {
  const absPreds = ctx?.cache?.absPreds
  const cmp = parseComparisonPredicate(pred)
  if (cmp) {
    const cacheable = absPreds && isAbsoluteExpr(cmp.lhs)
    if (cacheable && absPreds.has(pred)) return absPreds.get(pred)
    const targets = selectNodes(node, cmp.lhs, ctx)
    const matched = cmp.op === '!='
      ? targets.length > 0 && !targets.some(t => cachedNodeText(t, ctx).trim() === cmp.expected)
      : targets.some(t => {
          const text = cachedNodeText(t, ctx).trim()
          if (cmp.op === '^=') return text.startsWith(cmp.expected)
          if (cmp.op === '$=') return text.endsWith(cmp.expected)
          return text === cmp.expected
        })
    if (cacheable) absPreds.set(pred, matched)
    return matched
  }
  const cacheable = absPreds && isAbsoluteExpr(pred)
  if (cacheable && absPreds.has(pred)) return absPreds.get(pred)
  const matched = selectNodes(node, pred, ctx).length > 0
  if (cacheable) absPreds.set(pred, matched)
  return matched
}

function matchPageSpec(nodes, pageSpec, totalPages, docRoot = null) {
  if (!pageSpec) return nodes
  const allowed = new Set(resolvePageSpec(pageSpec, totalPages))
  return nodes.filter(node => {
    const p = pageNumberOf(node, docRoot)
    return p !== null && allowed.has(p)
  })
}

function applyPredicates(nodes, predicates, ctx) {
  let result = nodes
  for (const pred of predicates) {
    if (!pred) continue
    if (/^\d+$/.test(pred)) {
      const idx = Number(pred) - 1
      result = idx >= 0 && idx < result.length ? [result[idx]] : []
    } else if (pred === 'last' || pred === 'last()') {
      result = result.length ? [result.at(-1)] : []
    } else {
      result = result.filter(node => matchesFilterPredicate(node, pred, ctx))
    }
  }
  return result
}

function stepSegment(nodes, { axis, segment }, ctx) {
  if (segment === '.') return nodes
  const { tag, pageSpec, predicates } = parseSegment(segment)
  const next = []
  const seen = new Set()
  for (const node of nodes) {
    const pool = axis === 'descendant' ? collectDescendants(node) : (node.children ?? [])
    let matched = pool.filter(child => tag === '*' || nodeTag(child) === tag)
    if (tag === 'page' && pageSpec !== null) {
      matched = matchPageSpec(matched, pageSpec, ctx.totalPages, ctx.docRoot)
    }
    matched = applyPredicates(matched, predicates, ctx)
    for (const m of matched) {
      if (!seen.has(m)) {
        seen.add(m)
        next.push(m)
      }
    }
  }
  return next
}

function selectSinglePath(contextNode, raw, ctx) {
  if (!raw || raw === '.') return [contextNode]
  if (raw === '/') return ctx.docRoot ? [ctx.docRoot] : [contextNode]

  const isDescendantStart = raw.startsWith('//')
  const isAbsolute = raw.startsWith('/') && !isDescendantStart
  if (isAbsolute && ctx.docRoot && ctx.cache?.absPaths.has(raw)) {
    return ctx.cache.absPaths.get(raw)
  }
  const steps = splitPathSteps(raw)
  if (!steps.length) return []

  let current
  let rest = steps
  if (isDescendantStart) {
    const firstTag = parseSegment(steps[0].segment).tag
    current = firstTag === 'page' && ctx.docRoot ? [ctx.docRoot] : [contextNode]
  } else if (isAbsolute) {
    if (ctx.docRoot) {
      current = [ctx.docRoot]
    } else {
      const [first, ...tail] = steps
      const { tag, pageSpec, predicates } = parseSegment(first.segment)
      if (tag !== '*' && nodeTag(contextNode) !== tag) return []
      let base = [contextNode]
      if (tag === 'page' && pageSpec !== null) base = matchPageSpec(base, pageSpec, ctx.totalPages, ctx.docRoot)
      base = applyPredicates(base, predicates, ctx)
      current = base
      rest = tail
    }
  } else {
    current = [contextNode]
  }

  for (const step of rest) {
    current = stepSegment(current, step, ctx)
    if (!current.length) break
  }
  if (isAbsolute && ctx.docRoot && ctx.cache) {
    ctx.cache.absPaths.set(raw, current)
  }
  return current
}

function selectUnionPath(contextNode, raw, ctx) {
  const unionParts = splitUnion(raw)
  if (unionParts.length <= 1) {
    return selectSinglePath(contextNode, unionParts[0] ?? raw, ctx)
  }
  const merged = []
  const seen = new Set()
  for (const part of unionParts) {
    for (const node of selectSinglePath(contextNode, part, ctx)) {
      if (!seen.has(node)) {
        seen.add(node)
        merged.push(node)
      }
    }
  }
  return merged
}

export function selectNodes(contextNode, path, { docRoot = null, totalPages = 0 } = {}) {
  if (!contextNode) return []
  const raw = String(path ?? '').trim()
  if (!raw || raw === '.') return [contextNode]
  const resolvedDoc = docRoot ?? (contextNode.kind === 'document' ? contextNode : null)
  const inferredTotal = totalPages || resolvedDoc?.totalPages || (contextNode.kind === 'page' ? (pageNumberOf(contextNode) ?? 1) : 0)
  const ctx = { docRoot: resolvedDoc, totalPages: inferredTotal, cache: getDocCache(resolvedDoc) }

  const fallbackParts = splitFallback(raw)
  if (fallbackParts.length <= 1) {
    return selectUnionPath(contextNode, fallbackParts[0] ?? raw, ctx)
  }
  for (const branch of fallbackParts) {
    const found = selectUnionPath(contextNode, branch, ctx)
    if (found.length) return found
  }
  return []
}

export function matchesNode(node, pattern, { docRoot = null, totalPages = 0 } = {}) {
  if (!node) return false
  const raw = String(pattern ?? '').trim()
  if (!raw || raw === '*' || raw === '.') return true
  const fallbackParts = splitFallback(raw)
  if (fallbackParts.length > 1) {
    return fallbackParts.some(part => matchesNode(node, part, { docRoot, totalPages }))
  }
  const unionParts = splitUnion(raw)
  if (unionParts.length > 1) {
    return unionParts.some(part => matchesNode(node, part, { docRoot, totalPages }))
  }
  if (raw === '/') return node.kind === 'document'
  const resolvedTotal = totalPages || docRoot?.totalPages || (pageNumberOf(node) ?? 0)
  if (raw.startsWith('/') && docRoot) {
    return selectNodes(docRoot, raw, { docRoot, totalPages: resolvedTotal }).includes(node)
  }
  const cleaned = raw.startsWith('/') ? raw.slice(1) : raw
  const { tag, pageSpec, predicates } = parseSegment(cleaned)
  if (tag && tag !== '*' && nodeTag(node) !== tag) return false
  if (tag === 'page' && pageSpec !== null) {
    if (!matchPageSpec([node], pageSpec, resolvedTotal, docRoot).length) return false
  }
  if (predicates.length) {
    const ctx = { docRoot, totalPages: resolvedTotal, cache: getDocCache(docRoot) }
    for (const pred of predicates) {
      if (/^\d+$/.test(pred) || pred === 'last' || pred === 'last()') continue
      if (!matchesFilterPredicate(node, pred, ctx)) return false
    }
  }
  return true
}

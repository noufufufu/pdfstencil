import { findByPath, nodeText } from './treeQuery.js'

let nextId = 1
export function createId(prefix = 'prop') {
  return prefix + '-' + (nextId++)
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

export function resolvePageRange(spec, total) {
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
      const from = Math.max(1, Math.min(total, start))
      const to = Math.max(1, Math.min(total, end))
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

export function tableColumnCount(tableNode) {
  if (!tableNode || tableNode.kind !== 'table') return 0
  let maxCols = 0
  for (const row of tableNode.children ?? []) {
    if (row.kind !== 'tr') continue
    const cells = (row.children ?? []).filter(child => child.kind === 'td')
    maxCols = Math.max(maxCols, cells.length)
  }
  return maxCols
}

export function tableRowsPreview(tableNode) {
  if (!tableNode || tableNode.kind !== 'table') return []
  const rows = []
  let rowIndex = 0
  for (const row of tableNode.children ?? []) {
    if (row.kind !== 'tr') continue
    rowIndex++
    const cells = (row.children ?? []).filter(child => child.kind === 'td').map(nodeText)
    rows.push({ rowNumber: rowIndex, cells })
  }
  return rows
}

export function defaultColumns(count) {
  return Array.from({ length: Math.max(1, count) }, (_, i) => ({
    col: i + 1,
    name: 'col' + (i + 1),
  }))
}

export function createPropertyFromNode(node, path, pageNumber, { inPageScope = false } = {}) {
  const id = createId('prop')
  if (!node) {
    return {
      id,
      name: 'field',
      kind: 'value',
      ...(inPageScope ? {} : { page: pageNumber }),
      path: '',
    }
  }
  if (node.kind === 'page' && !inPageScope) {
    return {
      id,
      name: 'pages',
      kind: 'page',
      range: '1..end',
      properties: [],
    }
  }
  if (node.kind === 'table') {
    return {
      id,
      name: 'items',
      kind: 'table',
      ...(inPageScope ? {} : { page: pageNumber }),
      path,
      skipHeader: true,
      excludedRows: [],
      columns: defaultColumns(tableColumnCount(node)),
    }
  }
  return {
    id,
    name: 'field',
    kind: 'value',
    ...(inPageScope ? {} : { page: pageNumber }),
    path,
  }
}

export function requiredPages(rule, totalPages) {
  const pages = new Set()
  for (const prop of rule?.properties ?? []) {
    if (prop.kind === 'page') {
      for (const p of resolvePageRange(prop.range, totalPages)) pages.add(p)
    } else if (prop.page >= 1 && prop.page <= totalPages) {
      pages.add(prop.page)
    }
  }
  return [...pages].sort((a, b) => a - b)
}

function appendTableRows(targetObj, tableNode, prop) {
  const columns = prop.columns ?? []
  for (const col of columns) {
    if (!col.name) continue
    if (!Array.isArray(targetObj[col.name])) targetObj[col.name] = []
  }
  if (!tableNode || tableNode.kind !== 'table') return
  const excluded = new Set(prop.excludedRows ?? [])
  let rowIndex = 0
  for (const row of tableNode.children ?? []) {
    if (row.kind !== 'tr') continue
    rowIndex++
    if (prop.skipHeader && rowIndex === 1) continue
    if (excluded.has(rowIndex)) continue
    const cells = (row.children ?? []).filter(child => child.kind === 'td')
    for (const col of columns) {
      if (!col.name) continue
      const cell = cells[(col.col ?? 1) - 1]
      targetObj[col.name].push(cell ? nodeText(cell) : '')
    }
  }
}

export function evaluateMapping(rule, pageRoots, totalPages) {
  const output = {}
  for (const prop of rule?.properties ?? []) {
    if (!prop.name) continue
    if (prop.kind === 'value') {
      const root = pageRoots.get(prop.page)
      const matched = root ? findByPath(root, prop.path) : null
      output[prop.name] = matched ? nodeText(matched) : null
    } else if (prop.kind === 'table') {
      const tableObj = {}
      const root = pageRoots.get(prop.page)
      const matched = root ? findByPath(root, prop.path) : null
      appendTableRows(tableObj, matched, prop)
      output[prop.name] = tableObj
    } else if (prop.kind === 'page') {
      const pageObj = {}
      const children = prop.properties ?? []
      for (const child of children) {
        if (!child.name) continue
        if (child.kind === 'value') {
          pageObj[child.name] = []
        } else if (child.kind === 'table') {
          const tableObj = {}
          for (const col of child.columns ?? []) {
            if (col.name) tableObj[col.name] = []
          }
          pageObj[child.name] = tableObj
        }
      }
      for (const p of resolvePageRange(prop.range, totalPages)) {
        const root = pageRoots.get(p)
        if (!root) continue
        for (const child of children) {
          if (!child.name) continue
          if (child.kind === 'value') {
            const matched = findByPath(root, child.path)
            pageObj[child.name].push(matched ? nodeText(matched) : null)
          } else if (child.kind === 'table') {
            const matched = findByPath(root, child.path)
            appendTableRows(pageObj[child.name], matched, child)
          }
        }
      }
      output[prop.name] = pageObj
    }
  }
  return output
}

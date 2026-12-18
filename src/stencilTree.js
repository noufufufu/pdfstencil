import { absolutePath, createDocumentRoot, selectNodes } from './treeQuery.js'

/**
 * Stencil v2 ツリー内のノードを配列パス（例: ['properties', 'pages', 'templates', 0, 'properties', 'items']）
 * で参照・更新するための UI 向けヘルパー。
 */

export function pointerKey(pointer) {
  return JSON.stringify(pointer ?? [])
}

export function getAtPointer(root, pointer) {
  let cur = root
  for (const seg of pointer ?? []) {
    if (cur == null) return undefined
    cur = cur[seg]
  }
  return cur
}

export function cloneStencil(stencil) {
  return JSON.parse(JSON.stringify(stencil))
}

export function uniqueKey(obj, base) {
  if (!obj || !(base in obj)) return base
  let n = 2
  while (`${base}${n}` in obj) n++
  return `${base}${n}`
}

export function inferNodeKind(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null
  if (node.kind) return node.kind
  if ('value-of' in node || 'valueOf' in node) return 'value-of'
  if ('apply-as-array' in node) return 'apply-as-array'
  if ('apply-as-properties' in node) return 'apply-as-properties'
  if ('properties' in node) return 'properties'
  return null
}

export function isTableApplyNode(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false
  const sel = String(node.select ?? node['apply-as-array'] ?? node['apply-as-properties'] ?? '').trim()
  if (/(?:^|\/)tr(?:\[[^\]]*\])?$/.test(sel)) return true
  const tpls = Array.isArray(node.templates) ? node.templates : (node.templates ? [node.templates] : [])
  return tpls.some(t => /^tr(?:\[|$)/.test(String(t?.match ?? '').trim()))
}

/**
 * 選択されたノード（table / その他）から Stencil v2 の初期式を生成する。
 */
export function createExprFromPdfNode(pdfNode, selectPath) {
  if (!pdfNode) {
    return { suggestedKey: 'field', expr: { kind: 'value-of', select: selectPath || '' } }
  }
  if (pdfNode.kind === 'table') {
    let maxCols = 0
    for (const row of pdfNode.children ?? []) {
      if (row.kind !== 'tr') continue
      const cols = (row.children ?? []).filter(c => c.kind === 'td').length
      if (cols > maxCols) maxCols = cols
    }
    const colCount = Math.max(1, maxCols)
    const rowProps = {}
    for (let i = 1; i <= colCount; i++) {
      rowProps[`col${i}`] = { kind: 'value-of', select: `td[${i}]` }
    }
    const trSelect = selectPath ? `${selectPath}/tr` : 'tr'
    return {
      suggestedKey: 'items',
      expr: {
        kind: 'apply-as-array',
        select: trSelect,
        skip: [1],
        templates: [
          {
            match: 'tr',
            kind: 'properties',
            properties: rowProps,
          },
        ],
      },
    }
  }
  if (pdfNode.kind === 'repeat') {
    const groupSelect = selectPath ? `${selectPath}/group` : 'group'
    return {
      suggestedKey: 'items',
      expr: {
        kind: 'apply-as-array',
        select: groupSelect,
        templates: [
          {
            match: 'group',
            kind: 'properties',
            properties: {},
          },
        ],
      },
    }
  }
  return {
    suggestedKey: 'field',
    expr: { kind: 'value-of', select: selectPath || '' },
  }
}

/**
 * 指定ポインタの式を評価するときの「親コンテキストノード群」を現在の pageRoots から解決する。
 */
export function resolveContextNodes(stencil, pointer, pageRoots, totalPages, currentPage) {
  const docRoot = createDocumentRoot(pageRoots, totalPages)
  const ctx = { docRoot, totalPages: docRoot.totalPages }
  let currentNodes = [docRoot]
  let cur = stencil.root
  const path = pointer ?? []

  for (let i = 0; i < path.length; i++) {
    const seg = path[i]
    if (cur == null) break
    if (seg === 'templates' && cur) {
      const sel = cur.select ?? cur['apply-as-array'] ?? cur['apply-as-properties']
      if (sel) {
        const skipSet = new Set(cur.skip ?? [])
        const nextNodes = []
        for (const n of currentNodes) {
          const found = selectNodes(n, sel, ctx)
          found.forEach((item, idx) => {
            if (!skipSet.has(idx + 1)) nextNodes.push(item)
          })
        }
        // 現在表示中のページに属するノードがあれば優先的に先頭へ寄せる
        if (currentPage && nextNodes.length > 1) {
          const onCurrent = nextNodes.filter(n =>
            n.kind === 'page' && (docRoot.pageNumbers?.get(n) === currentPage || n.label === `${currentPage}ページ`))
          if (onCurrent.length) currentNodes = onCurrent
          else currentNodes = nextNodes
        } else {
          currentNodes = nextNodes
        }
      }
    }
    cur = cur[seg]
  }
  return { docRoot, ctx, contextNodes: currentNodes }
}

/**
 * 絶対パス（例: /page#3/rect/table/tr[2]/td[1]）を、
 * コンテキストノード群の中で祖先にあたるノードからの相対パスに変換する。
 * コンテキストが document ルートのみならそのまま絶対パスを返す。
 */
export function toRelativePathFromContexts(absPath, contextNodes, pageIndex, fallbackPageNumber = null) {
  if (!absPath) return ''
  if (!contextNodes?.length || !pageIndex) return absPath
  let bestRel = null
  for (const ctxNode of contextNodes) {
    if (!ctxNode || ctxNode.kind === 'document') continue
    if (!pageIndex.meta.has(ctxNode)) continue
    const ctxAbs = absolutePath(pageIndex, ctxNode, fallbackPageNumber)
    if (!ctxAbs) continue
    if (absPath === ctxAbs) return '.'
    if (absPath.startsWith(ctxAbs + '/')) {
      const rel = absPath.slice(ctxAbs.length + 1)
      if (bestRel === null || rel.length < bestRel.length) bestRel = rel
    }
  }
  return bestRel ?? absPath
}

export function toRelativePathIfPossible(absPath, contextAbsPath) {
  if (!absPath || !contextAbsPath) return absPath || ''
  if (absPath === contextAbsPath) return '.'
  if (absPath.startsWith(contextAbsPath + '/')) {
    return absPath.slice(contextAbsPath.length + 1)
  }
  return absPath
}

/**
 * 新しいプロパティを追加する先の properties オブジェクトへのポインタを求める。
 */
export function findTargetPropertiesPointer(stencilRoot, activePointer) {
  const ptr = activePointer ?? []
  // アクティブノード自身またはその祖先で kind === 'properties' かつ properties オブジェクトを持つ最も近いものを探す
  for (let len = ptr.length; len >= 0; len--) {
    const sub = ptr.slice(0, len)
    const node = getAtPointer(stencilRoot, sub)
    if (node && !Array.isArray(node) && inferNodeKind(node) === 'properties') {
      return [...sub, 'properties']
    }
    // apply-as-* が選ばれている場合は、最初のテンプレート（properties型）を優先ターゲットにする
    if (len === ptr.length && node && !Array.isArray(node) &&
        (inferNodeKind(node) === 'apply-as-array' || inferNodeKind(node) === 'apply-as-properties')) {
      const firstTpl = node.templates?.[0]
      if (firstTpl && inferNodeKind(firstTpl) === 'properties') {
        return [...sub, 'templates', 0, 'properties']
      }
    }
  }
  return ['properties']
}

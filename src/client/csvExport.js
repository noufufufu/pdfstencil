/**
 * ファイルごとの transform 出力 JSON を結合し、
 * - ルートが配列なら 1 つの CSV（output.csv）
 * - ルートがオブジェクトなら各ルートプロパティごとに <プロパティ名>.csv
 * として切り出すユーティリティ。
 */

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
}

function formatCellValue(val) {
  if (val === null || val === undefined) return ''
  if (typeof val === 'object') return JSON.stringify(val)
  return String(val)
}

export function collectColumns(rows) {
  const seen = new Set()
  const cols = []
  for (const row of rows) {
    if (!isPlainObject(row)) continue
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key)
        cols.push(key)
      }
    }
  }
  return cols
}

/**
 * RFC 4180 準拠の CSV 文字列を生成する。
 * Excel で文字化けしないようデフォルトで UTF-8 BOM を先頭に付与する。
 */
export function rowsToCsv(rows, columns, { bom = true } = {}) {
  const cols = columns?.length ? columns : collectColumns(rows)
  const escape = v => {
    const s = formatCellValue(v)
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
    return s
  }
  const lines = [cols.map(escape).join(',')]
  for (const row of rows) {
    lines.push(cols.map(col => escape(row?.[col])).join(','))
  }
  return (bom ? '\uFEFF' : '') + lines.join('\r\n') + '\r\n'
}

export function sanitizeFileName(name) {
  return String(name ?? 'output')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '') || 'output'
}

function normalizeRow(item, meta, includeMeta) {
  const obj = isPlainObject(item) ? item : { value: item }
  if (!includeMeta) return { ...obj }
  return { _file: meta.fileName, _rule: meta.ruleId, ...obj }
}

function appendPropertyValue(bucket, val, meta, includeMeta) {
  if (val === null || val === undefined) return
  if (Array.isArray(val)) {
    for (const item of val) {
      if (item === null || item === undefined) continue
      bucket.push(normalizeRow(item, meta, includeMeta))
    }
  } else {
    bucket.push(normalizeRow(val, meta, includeMeta))
  }
}

/**
 * ファイルごとの transform 結果リストから、
 * 1) 結合 JSON（combinedJson）
 * 2) CSV 出力対象のテーブル一覧（tables: [{ id, fileName, label, columns, rows }]）
 * を生成する。
 *
 * @param {Array<{
 *   fileName: string,
 *   ruleId: string,
 *   transformed: any,
 *   error?: string | null,
 * }>} results
 * @param {{ includeMeta?: boolean, arrayFileName?: string }} options
 */
export function buildCombinedExport(results, { includeMeta = false, arrayFileName = 'output' } = {}) {
  const valid = results.filter(
    r => r && !r.error && r.transformed !== null && r.transformed !== undefined
  )
  if (!valid.length) {
    return { combinedJson: null, tables: [] }
  }

  const hasObjectRoot = valid.some(r => isPlainObject(r.transformed))

  // 全ファイルの transform が配列（または非オブジェクト）を返す場合 → 配列として結合し output.csv 1本
  if (!hasObjectRoot) {
    const rows = []
    for (const r of valid) {
      const meta = { fileName: r.fileName, ruleId: r.ruleId }
      appendPropertyValue(rows, r.transformed, meta, includeMeta)
    }
    const tables = rows.length
      ? [{
          id: arrayFileName,
          fileName: sanitizeFileName(arrayFileName) + '.csv',
          label: arrayFileName,
          columns: collectColumns(rows),
          rows,
        }]
      : []
    return { combinedJson: rows, tables }
  }

  // ルートがオブジェクトの場合 → ルート直下のプロパティごとに結合し、<プロパティ名>.csv を生成
  const merged = {}
  for (const r of valid) {
    const meta = { fileName: r.fileName, ruleId: r.ruleId }
    if (isPlainObject(r.transformed)) {
      for (const [key, val] of Object.entries(r.transformed)) {
        if (val === null || val === undefined) continue
        if (!Array.isArray(merged[key])) merged[key] = []
        appendPropertyValue(merged[key], val, meta, includeMeta)
      }
    } else {
      if (!Array.isArray(merged[arrayFileName])) merged[arrayFileName] = []
      appendPropertyValue(merged[arrayFileName], r.transformed, meta, includeMeta)
    }
  }

  const tables = Object.entries(merged)
    .filter(([, rows]) => rows.length > 0)
    .map(([key, rows]) => ({
      id: key,
      fileName: sanitizeFileName(key) + '.csv',
      label: key,
      columns: collectColumns(rows),
      rows,
    }))

  return { combinedJson: merged, tables }
}

/**
 * 抽出結果と検証結果からルールのマッチ度をスコア化する（自動判定用）。
 */
export function scoreRuleMatch(extracted, validations = []) {
  if (!isPlainObject(extracted)) return 0
  let nonNullFields = 0
  let itemRows = 0

  const countFields = obj => {
    for (const v of Object.values(obj)) {
      if (v === null || v === undefined) continue
      if (Array.isArray(v)) {
        itemRows += v.length
        for (const el of v) {
          if (isPlainObject(el)) {
            if (Object.values(el).some(x => x !== null && x !== undefined)) nonNullFields++
          } else if (el !== null && el !== undefined) {
            nonNullFields++
          }
        }
      } else if (isPlainObject(v)) {
        countFields(v)
      } else {
        nonNullFields++
      }
    }
  }
  countFields(extracted)

  if (nonNullFields === 0 && itemRows === 0) return 0

  const totalChecks = validations.length
  const passedChecks = validations.filter(v => v.ok).length
  const validationBonus = totalChecks > 0 ? (passedChecks / totalChecks) * 100 : 0
  return nonNullFields * 2 + itemRows + validationBonus
}

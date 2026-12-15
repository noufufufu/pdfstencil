import jsonata from 'jsonata'

const ERA_BASE = { 令和: 2018, R: 2018, 平成: 1988, H: 1988, 昭和: 1925, S: 1925, 大正: 1911, T: 1911, 明治: 1867, M: 1867 }
const TIME_TAIL = '(?:\\s*(?:\\([日月火水木金土]\\)|[日月火水木金土](?=\\s|午前|午後|\\d|$)))?(?:\\s*(?:(午前|午後)\\s*)?(\\d{1,2})[:時](\\d{1,2})(?:[:分](\\d{1,2})秒?|分)?)?'

const FULL_ISO_RE = new RegExp(`^((?:19|20)\\d{2})([\\/.-])(\\d{1,2})\\2(\\d{1,2})${TIME_TAIL}$`)
const FULL_JP_RE = new RegExp(`^((?:19|20)\\d{2})年(\\d{1,2})月(\\d{1,2})日${TIME_TAIL}$`)
const FULL_ERA_RE = new RegExp(`^(令和|平成|昭和|大正|明治|[RHSTM])(\\d{1,2}|元)(?:年(\\d{1,2})月(\\d{1,2})日|([\\/.-])(\\d{1,2})\\5(\\d{1,2}))${TIME_TAIL}$`)
const SHORT_JP_RE = new RegExp(`^(\\d{1,2})月(\\d{1,2})日${TIME_TAIL}$`)
const SHORT_SLASH_RE = new RegExp(`^(\\d{1,2})[\\/.-](\\d{1,2})${TIME_TAIL}$`)

function resolveBaseYearMonth(base) {
  if (typeof base === 'number' && Number.isFinite(base)) {
    if (Number.isInteger(base) && base >= 1900 && base <= 2999) {
      return { year: base, month: null }
    }
    const d = new Date(base)
    if (!Number.isNaN(d.getTime())) {
      return { year: d.getFullYear(), month: d.getMonth() + 1 }
    }
  }
  if (typeof base === 'string' && base.trim()) {
    const s = base.normalize('NFKC')
    const ymMatches = [...s.matchAll(/((?:19|20)\d{2})(?:年\s*(\d{1,2})月|[\/.-](\d{1,2}))/g)]
    if (ymMatches.length) {
      const last = ymMatches[ymMatches.length - 1]
      const year = Number(last[1])
      const month = Number(last[2] ?? last[3])
      if (month >= 1 && month <= 12) return { year, month }
    }
    const yMatch = /((?:19|20)\d{2})/.exec(s)
    if (yMatch) return { year: Number(yMatch[1]), month: null }
  }
  const now = new Date()
  return { year: now.getFullYear(), month: now.getMonth() + 1 }
}

function buildTimestamp(year, month, day, ampm, rawHour, rawMinute, rawSecond) {
  let hour = rawHour !== undefined ? Number(rawHour) : 0
  const minute = rawMinute !== undefined ? Number(rawMinute) : 0
  const second = rawSecond !== undefined ? Number(rawSecond) : 0
  if (ampm === '午前') {
    if (hour === 12) hour = 0
  } else if (ampm === '午後') {
    if (hour < 12) hour += 12
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null
  const d = new Date(year, month - 1, day, hour, minute, second)
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null
  return d.getTime()
}

/**
 * 日本語日付・和暦・年なし日付（午前/午後・曜日付き・年またぎ対応）をミリ秒に変換する。
 */
export function parseDateToMs(value, base) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = String(value ?? '').normalize('NFKC').trim()
  if (!text) return null

  let m = FULL_ISO_RE.exec(text)
  if (m) return buildTimestamp(Number(m[1]), Number(m[3]), Number(m[4]), m[5], m[6], m[7], m[8])

  m = FULL_JP_RE.exec(text)
  if (m) return buildTimestamp(Number(m[1]), Number(m[2]), Number(m[3]), m[4], m[5], m[6], m[7])

  m = FULL_ERA_RE.exec(text)
  if (m && ERA_BASE[m[1]]) {
    const eraYear = m[2] === '元' ? 1 : Number(m[2])
    const year = ERA_BASE[m[1]] + eraYear
    const month = Number(m[3] ?? m[6])
    const day = Number(m[4] ?? m[7])
    return buildTimestamp(year, month, day, m[8], m[9], m[10], m[11])
  }

  m = SHORT_JP_RE.exec(text) ?? SHORT_SLASH_RE.exec(text)
  if (m) {
    const month = Number(m[1])
    const day = Number(m[2])
    const { year: baseYear, month: baseMonth } = resolveBaseYearMonth(base)
    let year = baseYear
    if (baseMonth !== null) {
      if (month - baseMonth > 6) year = baseYear - 1
      else if (baseMonth - month > 6) year = baseYear + 1
    }
    return buildTimestamp(year, month, day, m[3], m[4], m[5], m[6])
  }

  return null
}

/**
 * transform 式（文字列または文字列配列）を単一文字列に正規化する。
 */
export function normalizeTransformExpr(expression) {
  if (Array.isArray(expression)) {
    return expression.map(line => String(line ?? '')).join('\n').trim()
  }
  return String(expression ?? '').trim()
}

const JSONATA_CACHE_LIMIT = 512
const jsonataCache = new Map()

const fnN = (value) => (
  typeof value === 'number' && Number.isFinite(value) ? value : 0
)
const fnNsum = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (!Array.isArray(value)) return 0
  let sum = 0
  for (let i = 0; i < value.length; i++) {
    const item = value[i]
    if (typeof item === 'number' && Number.isFinite(item)) sum += item
  }
  return sum
}
const fnParseDate = (value, base) => parseDateToMs(value, base)

/**
 * $n / $nsum / $parseDate を登録済みの JSONata 式をコンパイルする（結果をキャッシュ）。
 */
export function compileJsonata(expression) {
  const key = String(expression ?? '')
  const cached = jsonataCache.get(key)
  if (cached) return cached

  const compiled = jsonata(key)
  compiled.registerFunction('n', fnN)
  compiled.registerFunction('nsum', fnNsum)
  compiled.registerFunction('parseDate', fnParseDate)

  if (jsonataCache.size >= JSONATA_CACHE_LIMIT) {
    jsonataCache.delete(jsonataCache.keys().next().value)
  }
  jsonataCache.set(key, compiled)
  return compiled
}

function setByPath(target, rawPath, value) {
  const segments = rawPath.split('.').map(s => s.trim()).filter(Boolean)
  if (!segments.length) return
  let cur = target
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]
    if (!cur[seg] || typeof cur[seg] !== 'object' || Array.isArray(cur[seg])) {
      cur[seg] = {}
    }
    cur = cur[seg]
  }
  cur[segments[segments.length - 1]] = value
}

/**
 * 抽出結果に対して computed（{ "JSONata式": "パス" }）を定義順に評価し、
 * 結果をセットした新しいオブジェクトを返す。
 */
export async function evaluateComputed(data, computed) {
  if (!computed || typeof computed !== 'object' || Array.isArray(computed)) return data
  const entries = Object.entries(computed)
  if (!entries.length) return data

  const out = data && typeof data === 'object' && !Array.isArray(data)
    ? JSON.parse(JSON.stringify(data))
    : {}

  for (const [rawExpr, rawKey] of entries) {
    const expr = String(rawExpr ?? '').trim()
    const key = String(rawKey ?? '').trim()
    if (!key || !expr) continue
    const value = await compileJsonata(expr).evaluate(out)
    setByPath(out, key, value === undefined ? null : value)
  }
  return out
}

export async function evaluateTransform(data, expression) {
  const raw = normalizeTransformExpr(expression)
  if (!raw) return data
  return await compileJsonata(raw).evaluate(data)
}

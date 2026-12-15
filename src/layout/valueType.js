const currencyPrefix = '(?:[¥\\\\$€£]|JPY|USD)'
const currencySuffix = '(?:円|JPY|USD)'
const sign = '[+\\-−▲△]'
const timeSuffix = '(?:\\s+(\\d{1,2})[:時](\\d{1,2})(?:[:分](\\d{1,2})秒?|分)?)?'
const weekdaySuffix = '(?:\\s*\\([日月火水木金土]\\))?'

const isoDatePattern = new RegExp(`^(19|20)\\d{2}([\\/.-])(\\d{1,2})\\2(\\d{1,2})${weekdaySuffix}${timeSuffix}$`)
const jpFullDatePattern = new RegExp(`^(19|20)\\d{2}年(\\d{1,2})月(\\d{1,2})日${weekdaySuffix}${timeSuffix}$`)
const jpYearMonthPattern = /^(19|20)\d{2}年(\d{1,2})月$/
const ERA_BASE_YEAR = {
  令和: 2018, R: 2018,
  平成: 1988, H: 1988,
  昭和: 1925, S: 1925,
  大正: 1911, T: 1911,
  明治: 1867, M: 1867,
}

const eraDatePattern = new RegExp(`^(令和|平成|昭和|大正|明治|[RHSTM])(\\d{1,2}|元)(?:年(\\d{1,2})月(\\d{1,2})日|([\\/.-])(\\d{1,2})\\5(\\d{1,2}))${weekdaySuffix}${timeSuffix}$`)
const eraYearMonthPattern = /^(令和|平成|昭和|大正|明治)(\d{1,2}|元)年(\d{1,2})月$/
const jpMonthDayPattern = new RegExp(`^(\\d{1,2})月(\\d{1,2})日${weekdaySuffix}${timeSuffix}$`)

const numberBody = '(?:[1-9]\\d{0,2}(?:,\\d{3})+(?:\\.\\d+)?|(?:0|[1-9]\\d*)(?:\\.\\d+)?)'
const prefixedCurrencyPattern = new RegExp(`^(?:${sign}\\s*${currencyPrefix}|${currencyPrefix}\\s*${sign}?)\\s*${numberBody}$`)
const suffixedCurrencyPattern = new RegExp(`^${sign}?\\s*${numberBody}\\s*${currencySuffix}$`)
const plainNumberPattern = new RegExp(`^${sign}?${numberBody}$`)

function isValidMonthDay(month, day) {
  return month >= 1 && month <= 12 && day >= 1 && day <= 31
}

function isValidTime(hour, minute, second) {
  if (hour === undefined) return true
  const h = Number(hour), m = Number(minute), s = second === undefined ? 0 : Number(second)
  return h >= 0 && h <= 23 && m >= 0 && m <= 59 && s >= 0 && s <= 59
}

function toTimestamp(year, month, day, hour, minute, second) {
  const h = hour === undefined ? 0 : Number(hour)
  const m = minute === undefined ? 0 : Number(minute)
  const s = second === undefined ? 0 : Number(second)
  return new Date(year, month - 1, day, h, m, s, 0).getTime()
}

export function parseDateMs(raw) {
  const text = (raw ?? '').normalize('NFKC').trim()
  if (!text) return null

  let match = isoDatePattern.exec(text)
  if (match) {
    const year = Number(match[0].slice(0, 4))
    const month = Number(match[3]), day = Number(match[4])
    if (isValidMonthDay(month, day) && isValidTime(match[5], match[6], match[7])) {
      return toTimestamp(year, month, day, match[5], match[6], match[7])
    }
    return null
  }

  match = jpFullDatePattern.exec(text)
  if (match) {
    const year = Number(match[0].slice(0, 4))
    const month = Number(match[2]), day = Number(match[3])
    if (isValidMonthDay(month, day) && isValidTime(match[4], match[5], match[6])) {
      return toTimestamp(year, month, day, match[4], match[5], match[6])
    }
    return null
  }

  match = jpYearMonthPattern.exec(text)
  if (match) {
    const year = Number(match[0].slice(0, 4))
    const month = Number(match[2])
    return month >= 1 && month <= 12 ? toTimestamp(year, month, 1) : null
  }

  match = eraDatePattern.exec(text)
  if (match) {
    const base = ERA_BASE_YEAR[match[1]]
    const eraYear = match[2] === '元' ? 1 : Number(match[2])
    const month = Number(match[3] ?? match[6])
    const day = Number(match[4] ?? match[7])
    if (base && isValidMonthDay(month, day) && isValidTime(match[8], match[9], match[10])) {
      return toTimestamp(base + eraYear, month, day, match[8], match[9], match[10])
    }
    return null
  }

  match = eraYearMonthPattern.exec(text)
  if (match) {
    const base = ERA_BASE_YEAR[match[1]]
    const eraYear = match[2] === '元' ? 1 : Number(match[2])
    const month = Number(match[3])
    return base && month >= 1 && month <= 12 ? toTimestamp(base + eraYear, month, 1) : null
  }

  return null
}

export function parseNumberValue(raw) {
  const text = (raw ?? '').normalize('NFKC').trim()
  if (!text || !isNumberString(text)) return null
  const negative = /[-−▲△]/.test(text)
  const digits = text.replace(/[^0-9.]/g, '')
  if (!digits) return null
  const num = Number(digits)
  if (!Number.isFinite(num)) return null
  return negative ? -num : num
}

export function parseTypedValue(raw, explicitType) {
  const text = (raw ?? '').trim()
  if (!text) return null
  const type = explicitType ?? classifyString(text)
  if (type === 'date') {
    const ms = parseDateMs(text)
    return ms !== null ? ms : text
  }
  if (type === 'number') {
    const num = parseNumberValue(text)
    return num !== null ? num : text
  }
  return text
}

function isDateString(text) {
  let match = isoDatePattern.exec(text)
  if (match) return isValidMonthDay(Number(match[3]), Number(match[4])) && isValidTime(match[5], match[6], match[7])

  match = jpFullDatePattern.exec(text)
  if (match) return isValidMonthDay(Number(match[2]), Number(match[3])) && isValidTime(match[4], match[5], match[6])

  match = jpYearMonthPattern.exec(text)
  if (match) return Number(match[2]) >= 1 && Number(match[2]) <= 12

  match = eraDatePattern.exec(text)
  if (match) {
    const month = Number(match[3] ?? match[6])
    const day = Number(match[4] ?? match[7])
    return isValidMonthDay(month, day) && isValidTime(match[8], match[9], match[10])
  }

  match = eraYearMonthPattern.exec(text)
  if (match) return Number(match[3]) >= 1 && Number(match[3]) <= 12

  match = jpMonthDayPattern.exec(text)
  if (match) return isValidMonthDay(Number(match[1]), Number(match[2])) && isValidTime(match[3], match[4], match[5])

  return false
}

function isNumberString(text) {
  return prefixedCurrencyPattern.test(text) || suffixedCurrencyPattern.test(text) || plainNumberPattern.test(text)
}

export function classifyString(raw) {
  const text = (raw ?? '').normalize('NFKC').trim()
  if (!text) return 'string'
  if (isDateString(text)) return 'date'
  if (isNumberString(text)) return 'number'
  return 'string'
}

export function annotateValueTypes(node) {
  if (!node) return node
  const children = node.children?.map(annotateValueTypes)
  if (node.kind === 'string') {
    const valueType = classifyString(node.label)
    return children ? node.with({ valueType, children }) : node.with({ valueType })
  }
  return children ? node.with({ children }) : node
}

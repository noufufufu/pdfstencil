/**
 * 空間概念「並びと集まり（1次元ギャップ・リズム・揃え・周期性）」の純粋幾何モジュール。
 *
 * PDF の意味（Text / Table / Repeat 等）を知らず、1次元座標と隣接ギャップ列から
 * 「揃え軸グループ」「連続ラン」「周期的な繰り返し区間」を抽出する。
 */

/**
 * 1次元アンカー座標の近い要素を、許容幅内で「揃え軸グループ」にまとめる。
 *
 * @template T
 * @param {T[]} items
 * @param {{ anchorOf: (item: T) => number, toleranceOf: (item: T) => number }} options
 * @returns {T[][]}
 */
export function groupByAnchor(items, { anchorOf, toleranceOf }) {
  if (!items.length) return []
  const sorted = items.toSorted((a, b) => anchorOf(a) - anchorOf(b))
  const groups = []
  let reach = -Infinity
  for (const item of sorted) {
    const edge = anchorOf(item)
    if (edge > reach) groups.push([])
    groups.at(-1).push(item)
    reach = Math.max(reach, edge + toleranceOf(item))
  }
  return groups
}

/**
 * 並んだ要素列を、結合条件（canJoin）とギャップのリズム段差に従って連続ランへ分割する。
 *
 * @template T
 * @param {T[]} items
 * @param {{
 *   gapBetween: (prev: T, next: T, nextIndex: number) => number,
 *   canJoin?: (run: T[], runGaps: number[], next: T, gap: number, nextIndex: number) => boolean,
 *   minLength?: number,
 * }} options
 * @returns {Array<{ start: number, end: number, items: T[], gaps: number[] }>}
 */
export function splitRuns(items, { gapBetween, canJoin = () => true, minLength = 2 }) {
  if (!items.length) return []
  const runs = []
  let start = 0
  let run = [items[0]]
  let runGaps = []

  const flush = (end) => {
    if (run.length >= minLength) {
      runs.push({ start, end, items: run, gaps: runGaps })
    }
  }

  for (let i = 1; i < items.length; i++) {
    const prev = run.at(-1)
    const next = items[i]
    const gap = gapBetween(prev, next, i)
    if (canJoin(run, runGaps, next, gap, i)) {
      run.push(next)
      runGaps.push(gap)
    } else {
      flush(i)
      start = i
      run = [next]
      runGaps = []
    }
  }
  flush(items.length)
  return runs
}

export function median(values) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * 要素列 items とその間のギャップ列 gaps（長さ items.length - 1）から、
 * 周期 p（1 <= p <= maxPeriod）で minRepeats 回以上反復する非重複の周期区間を検出する。
 *
 * - 周期 p >= 2:
 *   各オフセット o (0..p-1) の対応要素同士が isSimilar を満たすこと。
 *   さらに、グループ境界ギャップがグループ内部ギャップより極端に狭くない（逆位相でない）ことを検証する。
 *   1 周期内の要素がすべて互いに似ている場合（実質 p = 1 の並び）は、
 *   境界ギャップが内部ギャップより明確に広い（段差がある）ときのみ p >= 2 として採用する。
 * - 周期 p = 1:
 *   isSingleRepeatable(item) が true の要素が minRepeats 個以上連続し、
 *   互いに isSimilar で、かつ隣接ギャップに急激な段差がない区間を採用する。
 *
 * @template T
 * @param {T[]} items
 * @param {number[]} gaps
 * @param {{
 *   isSimilar: (a: T, b: T) => boolean,
 *   isSingleRepeatable?: (item: T) => boolean,
 *   minRepeats?: number,
 *   maxPeriod?: number,
 *   minContrastForHomogeneous?: number,
 *   singleGapSpreadRatio?: number,
 * }} options
 * @returns {Array<{
 *   start: number,
 *   end: number,
 *   period: number,
 *   repeats: number,
 *   internalGapMedian: number,
 *   boundaryGapMedian: number,
 *   gapContrast: number,
 * }>}
 */
export function findPeriodicGroups(items, gaps, {
  isSimilar,
  isSingleRepeatable = () => false,
  minRepeats = 3,
  maxPeriod = 4,
  minContrastForHomogeneous = 1.2,
  singleGapSpreadRatio = 1.8,
}) {
  const n = items.length
  if (n < minRepeats) return []

  const candidates = []

  // 1. 複数要素の周期パターン (period = 2..maxPeriod)
  const maxP = Math.min(maxPeriod, Math.floor(n / minRepeats))
  for (let p = 2; p <= maxP; p++) {
    for (let start = 0; start + p * minRepeats <= n; start++) {
      // start から周期 p で何回連続して一致するか伸ばす（途中で巨大なセクション区切りがあれば打ち切る）
      let repeats = 1
      const seenBoundaryGaps = []
      while (start + (repeats + 1) * p <= n) {
        let allMatch = true
        for (let o = 0; o < p; o++) {
          const base = items[start + o]
          const prev = items[start + (repeats - 1) * p + o]
          const curr = items[start + repeats * p + o]
          if (!isSimilar(base, curr) || !isSimilar(prev, curr)) {
            allMatch = false
            break
          }
        }
        if (!allMatch) break
        const nextBoundary = gaps[start + repeats * p - 1] ?? 0
        if (seenBoundaryGaps.length >= 1) {
          const med = median(seenBoundaryGaps)
          if (med > 1 && nextBoundary > Math.max(med * 2.5, med + 15)) break
        }
        seenBoundaryGaps.push(nextBoundary)
        repeats++
      }

      if (repeats < minRepeats) continue

      // 各繰り返し長 r (repeats..minRepeats) のうち最大を採用候補とする
      // まず最大長でギャップ位相と均質性をチェック
      const end = start + repeats * p
      const internalGaps = []
      const boundaryGaps = []
      for (let r = 0; r < repeats; r++) {
        const baseIdx = start + r * p
        for (let o = 0; o < p - 1; o++) {
          internalGaps.push(gaps[baseIdx + o] ?? 0)
        }
        if (r < repeats - 1) {
          boundaryGaps.push(gaps[baseIdx + p - 1] ?? 0)
        }
      }

      const internalMed = median(internalGaps)
      const boundaryMed = median(boundaryGaps)
      const internalMax = internalGaps.length ? Math.max(...internalGaps) : 0
      const boundaryMin = boundaryGaps.length ? Math.min(...boundaryGaps) : 0

      // 逆位相チェック: グループ境界が内部より明確に狭い場合は逆位相なので棄却
      if (boundaryMed + 0.5 < internalMed) continue

      // 内部ギャップに境界ギャップを大きく上回るセクション区切りが混ざっている候補は棄却
      if (internalMax > Math.max(boundaryMed * 2.0, boundaryMed + 10)) continue

      // 境界ギャップのばらつきが大きすぎる（途中で大セクション区切りを跨いでいる）場合は分割すべき
      const boundaryMax = boundaryGaps.length ? Math.max(...boundaryGaps) : 0
      if (boundaryMed > 1 && boundaryMax > Math.max(boundaryMed * 2.5, boundaryMed + 15)) continue

      // 1 周期内の要素同士が全部似ているか（同質列か）を確認
      let homogeneous = true
      for (let o = 1; o < p; o++) {
        if (!isSimilar(items[start], items[start + o])) {
          homogeneous = false
          break
        }
      }

      const gapContrast = internalMed > 0.1
        ? boundaryMed / internalMed
        : (boundaryMed > 0.5 ? 2.0 : 1.0)
      const strictSeparation = boundaryMin > internalMax + 0.2

      // 同質列（A, A, A, A...）を周期 p >= 2 に切るのは、明確な gap 段差があるときのみ
      if (homogeneous && !(strictSeparation && gapContrast >= minContrastForHomogeneous)) {
        continue
      }

      // 前後の外縁ギャップが境界ギャップ以上か（自然な位相ボーナスの計算）
      const leadingGap = start > 0 ? (gaps[start - 1] ?? Infinity) : Infinity
      const trailingGap = end < n ? (gaps[end - 1] ?? Infinity) : Infinity
      const edgeBonus =
        (leadingGap >= boundaryMed - 0.5 ? 1 : 0) +
        (trailingGap >= boundaryMed - 0.5 ? 1 : 0)

      // スコア: 明確な gap 分離 + カバー要素数 + 位相の自然さ - 過度に長い周期のペナルティ
      const span = end - start
      const score =
        span * 10 +
        (strictSeparation ? 25 : 0) +
        Math.min(gapContrast, 3) * 10 +
        edgeBonus * 6 -
        p * 2

      candidates.push({
        start,
        end,
        period: p,
        repeats,
        internalGapMedian: internalMed,
        boundaryGapMedian: boundaryMed,
        gapContrast,
        score,
      })
    }
  }

  // 2. 単一複合ブロックの繰り返し (period = 1)
  {
    let i = 0
    while (i < n) {
      if (!isSingleRepeatable(items[i])) {
        i++
        continue
      }
      let j = i + 1
      const runGaps = []
      while (j < n && isSingleRepeatable(items[j]) && isSimilar(items[i], items[j]) && isSimilar(items[j - 1], items[j])) {
        const g = gaps[j - 1] ?? 0
        if (runGaps.length >= 1) {
          const med = median(runGaps)
          const hi = Math.max(med * singleGapSpreadRatio, med + 8)
          const lo = med > 4 ? med / singleGapSpreadRatio : 0
          if (g > hi || g < lo) break
        }
        runGaps.push(g)
        j++
      }
      const repeats = j - i
      if (repeats >= minRepeats) {
        const med = median(runGaps)
        candidates.push({
          start: i,
          end: j,
          period: 1,
          repeats,
          internalGapMedian: 0,
          boundaryGapMedian: med,
          gapContrast: 1,
          score: repeats * 8,
        })
      }
      i = j > i + 1 ? j : i + 1
    }
  }

  if (!candidates.length) return []

  // スコア降順で非重複区間を選択
  candidates.sort((a, b) => b.score - a.score || (b.end - b.start) - (a.end - a.start) || a.start - b.start)
  const selected = []
  for (const cand of candidates) {
    const overlaps = selected.some(s => cand.start < s.end && cand.end > s.start)
    if (overlaps) continue
    selected.push({
      start: cand.start,
      end: cand.end,
      period: cand.period,
      repeats: cand.repeats,
      internalGapMedian: cand.internalGapMedian,
      boundaryGapMedian: cand.boundaryGapMedian,
      gapContrast: cand.gapContrast,
    })
  }
  return selected.sort((a, b) => a.start - b.start)
}

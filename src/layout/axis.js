/**
 * 水平・垂直の対称な処理を共通化するための軸定義と 1 次元幾何ヘルパー。
 */

export const HORIZONTAL = Object.freeze({
  name: 'horizontal',
  start: 'left',
  end: 'right',
  crossStart: 'top',
  crossEnd: 'bottom',
  crossSides: ['top', 'bottom'],
  ends: ['left', 'right'],
})

export const VERTICAL = Object.freeze({
  name: 'vertical',
  start: 'top',
  end: 'bottom',
  crossStart: 'left',
  crossEnd: 'right',
  crossSides: ['left', 'right'],
  ends: ['top', 'bottom'],
})

export const AXES = Object.freeze([HORIZONTAL, VERTICAL])

/** 2 つの値が許容誤差 tolerance 以内か */
export function near(a, b, tolerance) {
  return Math.abs(a - b) <= tolerance
}

/** 1 次元区間 [a1, a2] と [b1, b2] の重なり量（負なら離れている距離のマイナス） */
export function intervalOverlap(a1, a2, b1, b2) {
  return Math.min(a2, b2) - Math.max(a1, b1)
}

/** 1 次元区間 [a1, a2] と [b1, b2] が許容誤差 tolerance 以内で接触・重なりするか */
export function intervalsTouch(a1, a2, b1, b2, tolerance = 0) {
  return Math.max(a1, b1) <= Math.min(a2, b2) + tolerance
}

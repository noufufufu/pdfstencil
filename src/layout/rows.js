import { Box } from './Box.js'
import { near } from './axis.js'
import { RATIO } from './tolerances.js'

/** コンテナ内で左右に均等な余白を持つ単独文字列を「行（中央ぞろえ）」として包む */
export function addCenteredRows(nodes, limitsByString) {
  const rows = []
  const layout = nodes.map(box => {
    const { top, bottom } = box
    if (box.kind !== 'string' || box.left >= box.right || top >= bottom) return box
    const { left, right } = limitsByString.get(box)
    const em = box.em
    const leftMargin = box.left - left
    const rightMargin = right - box.right
    if (leftMargin <= RATIO.ROW_MIN_MARGIN * em ||
        rightMargin <= RATIO.ROW_MIN_MARGIN * em ||
        !near(leftMargin, rightMargin, RATIO.ROW_MARGIN_DIFF * em)) {
      return box
    }
    const row = new Box({ id: 'row/' + box.id, kind: 'row', label: '行（中央ぞろえ）', left, top, right, bottom, children: [box] })
    rows.push(row)
    return row
  })
  return layout.filter(box => box.kind !== 'whitespace' || !rows.some(row => row.contains(box)))
}

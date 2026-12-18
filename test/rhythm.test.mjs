import assert from 'node:assert/strict'
import { OPS } from 'pdfjs-dist'
import {
  Box,
  buildLayout,
  collectGridVariants,
  findPeriodicGroups,
  groupByAnchor,
  groupRepeatingBlocks,
  splitRuns,
} from '../src/layout/index.js'
import { joinAdjacent } from '../src/layout/joinAdjacent.js'
import { evaluateStencil } from '../src/stencil.js'
import { createExprFromPdfNode } from '../src/stencilTree.js'
import { graphicsCollector } from '../src/primitives.js'
import { absolutePath, indexTree, selectNodes, createDocumentRoot } from '../src/treeQuery.js'

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('groupByAnchor: 近いアンカー座標のみ同一グループに束ねる', () => {
  const items = [
    { id: 'a', x: 50, h: 12 },
    { id: 'b', x: 51, h: 12 },
    { id: 'c', x: 200, h: 12 },
    { id: 'd', x: 200.5, h: 12 },
  ]
  const groups = groupByAnchor(items, {
    anchorOf: item => item.x,
    toleranceOf: item => item.h * 0.1,
  })
  assert.equal(groups.length, 2)
  assert.deepEqual(groups[0].map(i => i.id), ['a', 'b'])
  assert.deepEqual(groups[1].map(i => i.id), ['c', 'd'])
})

test('splitRuns: ギャップのリズム段差で連続ランを分割する', () => {
  const items = [0, 1, 2, 3, 4]
  const gaps = [4, 4.2, 16, 4]
  const runs = splitRuns(items, {
    gapBetween: (_prev, _next, i) => gaps[i - 1],
    canJoin: (_run, runGaps, _next, gap) => {
      const prevGap = runGaps.at(-1)
      return prevGap === undefined || gap <= prevGap * 1.8
    },
    minLength: 2,
  })
  assert.equal(runs.length, 2)
  assert.deepEqual(runs[0].items, [0, 1, 2])
  assert.deepEqual(runs[1].items, [3, 4])
})

test('findPeriodicGroups: a19.pdf型の周期2×5回を正位相で抽出し、ヘッダと右寄せページ番号を弾く', () => {
  const items = [
    { kind: 'title', left: 110, width: 374, height: 32 },
    { kind: 'point', left: 58, width: 419, height: 35 },
    { kind: 'box', left: 56, width: 429, height: 51 },
    // 5 回の [見出し, 枠]
    { kind: 'head', left: 53, width: 291, height: 22 },
    { kind: 'frame', left: 53, width: 430, height: 76 },
    { kind: 'head', left: 53, width: 322, height: 21 },
    { kind: 'frame', left: 53, width: 430, height: 76 },
    { kind: 'head', left: 53, width: 302, height: 21 },
    { kind: 'frame', left: 53, width: 430, height: 76 },
    { kind: 'head', left: 53, width: 283, height: 21 },
    { kind: 'frame', left: 53, width: 430, height: 76 },
    { kind: 'head', left: 53, width: 398, height: 21 },
    { kind: 'frame', left: 53, width: 430, height: 76 },
    // ページ番号 19
    { kind: 'leaf', left: 475, width: 9, height: 6 },
  ]
  const gaps = [4.1, 5.0, 13.4, 3.5, 5.3, 3.7, 5.2, 3.8, 5.0, 4.0, 4.9, 4.1, 4.5]
  const ranges = findPeriodicGroups(items, gaps, {
    isSimilar: (a, b) => a.kind === b.kind && Math.abs(a.left - b.left) < 10,
  })
  assert.equal(ranges.length, 1)
  assert.equal(ranges[0].start, 3)
  assert.equal(ranges[0].end, 13)
  assert.equal(ranges[0].period, 2)
  assert.equal(ranges[0].repeats, 5)
})

test('findPeriodicGroups: 2回だけの繰り返しでは暴走しない', () => {
  const items = [
    { kind: 'head' }, { kind: 'frame' },
    { kind: 'head' }, { kind: 'frame' },
  ]
  const gaps = [3.5, 10, 3.5]
  const ranges = findPeriodicGroups(items, gaps, {
    isSimilar: (a, b) => a.kind === b.kind,
    minRepeats: 3,
  })
  assert.equal(ranges.length, 0)
})

test('findPeriodicGroups: 途中に大セクション区切りがあれば2つの独立リピートへ分かれる', () => {
  const items = [
    { kind: 'head' }, { kind: 'frame' },
    { kind: 'head' }, { kind: 'frame' },
    { kind: 'head' }, { kind: 'frame' },
    { kind: 'head' }, { kind: 'frame' },
    { kind: 'head' }, { kind: 'frame' },
    { kind: 'head' }, { kind: 'frame' },
  ]
  const gaps = [3, 6, 3, 6, 3, 36, 3, 6, 3, 6, 3]
  const ranges = findPeriodicGroups(items, gaps, {
    isSimilar: (a, b) => a.kind === b.kind,
  })
  assert.equal(ranges.length, 2)
  assert.deepEqual(ranges.map(r => [r.start, r.end, r.repeats]), [[0, 6, 3], [6, 12, 3]])
})

test('findPeriodicGroups: 同質列は明確なgap段差があるときのみ周期2として切る', () => {
  const items = Array.from({ length: 6 }, () => ({ kind: 'row' }))
  const flatGaps = [5, 5, 5, 5, 5]
  const flatResult = findPeriodicGroups(items, flatGaps, {
    isSimilar: (a, b) => a.kind === b.kind,
  })
  assert.equal(flatResult.length, 0)

  const groupedGaps = [2, 12, 2, 12, 2]
  const groupedResult = findPeriodicGroups(items, groupedGaps, {
    isSimilar: (a, b) => a.kind === b.kind,
  })
  assert.equal(groupedResult.length, 1)
  assert.equal(groupedResult[0].period, 2)
  assert.equal(groupedResult[0].repeats, 3)
})

test('buildLayout + Stencil: 擬似a19レイアウトからrepeat > group×5を検出し配列抽出できる', () => {
  const strings = []
  const graphics = []
  let sid = 0
  let gid = 0
  const addStr = (label, left, top, right, bottom) => {
    strings.push({
      id: `s${++sid}`,
      kind: 'string',
      label,
      left, top, right, bottom,
      lineHeight: bottom - top,
      fontKey: '["f1",12,0,0,12]',
    })
  }
  const addRect = (left, top, right, bottom) => {
    graphics.push({
      id: `g${++gid}`,
      kind: 'rect',
      label: '矩形',
      left, top, right, bottom,
      strokeColor: '#000000',
      fillColor: 'none',
    })
  }

  // 上部ヘッダ（左端・幅が異なる）
  addStr('第5回 短母音', 180, 20, 340, 38)
  addStr('POINT! 読めるようにしましょう。', 80, 60, 420, 74)

  // 5 ブロックの [見出し行(HBox) + 枠(rect内に単語)]
  const labels = [
    ['1', 'A a', 'ant', 'apple'],
    ['2', 'O o', 'on', 'orange'],
    ['3', 'U u', 'up', 'under'],
    ['4', 'E e', 'egg', 'end'],
    ['5', 'I i', 'ink', 'in'],
  ]
  let y = 120
  for (const [num, vowel, w1, w2] of labels) {
    // 見出し行 (HBox: 番号 + 発音 + 説明)
    addStr(num, 53, y, 70, y + 18)
    addStr(vowel, 110, y, 170, y + 18)
    addStr(`${vowel} の読み方`, 240, y, 360, y + 18)
    y += 18 + 3.5 // 狭い内部 gap

    // 例題枠
    addRect(53, y, 483, y + 70)
    addStr(w1, 90, y + 40, 150, y + 56)
    addStr(w2, 220, y + 40, 290, y + 56)
    y += 70 + 6.0 // 広い境界 gap
  }

  // 右寄せページ番号 19
  addStr('19', 475, y + 4, 488, y + 14)

  const pageRoot = buildLayout(strings, graphics, { width: 516, height: 728 }, 1)
  const docRoot = createDocumentRoot(new Map([[1, pageRoot]]), 1)
  const repeatNodes = selectNodes(docRoot, '/page#1/repeat', { docRoot, totalPages: 1 })
  assert.equal(repeatNodes.length, 1, 'repeat ノードが1つ検出されること')

  const repeatNode = repeatNodes[0]
  const groups = (repeatNode.children ?? []).filter(c => c.kind === 'group')
  assert.equal(groups.length, 5, 'group ノードが5件検出されること')

  // ヘッダとページ番号 19 は repeat に含まれないこと
  assert.ok(repeatNode.top >= 119, 'ヘッダを巻き込まないこと')
  assert.ok(repeatNode.bottom < y, 'ページ番号19を巻き込まないこと')

  // StencilTree の自動式生成 + evaluateStencil で配列抽出できること
  const idx = indexTree(pageRoot)
  const repeatPath = absolutePath(idx, repeatNode, 1)
  assert.equal(repeatPath, '/page#1/repeat')

  const generated = createExprFromPdfNode(repeatNode, repeatPath)
  assert.equal(generated.expr.kind, 'apply-as-array')
  assert.equal(generated.expr.select, '/page#1/repeat/group')

  generated.expr.templates[0].properties = {
    number: { kind: 'value-of', select: 'hbox[1]/number', type: 'number' },
    vowel: { kind: 'value-of', select: 'hbox[1]/string[1]' },
    firstWord: { kind: 'value-of', select: 'hbox[2]/string[1]' },
    secondWord: { kind: 'value-of', select: 'hbox[2]/string[2]' },
  }
  const stencil = {
    version: 2,
    gridSize: 0,
    root: { kind: 'properties', properties: { sections: generated.expr } },
  }
  const extracted = evaluateStencil(stencil, new Map([[1, pageRoot]]), 1)
  assert.equal(extracted.sections.length, 5)
  assert.deepEqual(extracted.sections.map(s => s.number), [1, 2, 3, 4, 5])
  assert.deepEqual(extracted.sections.map(s => s.vowel), ['A a', 'O o', 'U u', 'E e', 'I i'])
  assert.deepEqual(extracted.sections.map(s => s.firstWord), ['ant', 'on', 'up', 'egg', 'ink'])
  assert.deepEqual(extracted.sections.map(s => s.secondWord), ['apple', 'orange', 'under', 'end', 'in'])

  // repeatGroups: false で OFF にできること
  const withoutRepeat = buildLayout(strings, graphics, { width: 516, height: 728 }, 1, {
    pipeline: { repeatGroups: false },
  })
  const docNoRepeat = createDocumentRoot(new Map([[1, withoutRepeat]]), 1)
  assert.equal(selectNodes(docNoRepeat, '/page#1/repeat', { docRoot: docNoRepeat, totalPages: 1 }).length, 0)
})

test('groupRepeatingBlocks: 既存のテキスト段落統合(rhythm.js)が壊れずに機能する', () => {
  const strings = [
    { id: 's1', kind: 'string', label: '1行目の文章です', left: 50, top: 100, right: 200, bottom: 112, lineHeight: 12 },
    { id: 's2', kind: 'string', label: '2行目の文章です', left: 50, top: 116, right: 200, bottom: 128, lineHeight: 12 },
    { id: 's3', kind: 'string', label: '別段落の文章です', left: 50, top: 160, right: 200, bottom: 172, lineHeight: 12 },
  ]
  const pageRoot = buildLayout(strings, [], { width: 500, height: 400 }, 1)
  const docRoot = createDocumentRoot(new Map([[1, pageRoot]]), 1)
  const texts = selectNodes(docRoot, '/page#1//text', { docRoot, totalPages: 1 })
  assert.equal(texts.length, 1)
  assert.equal((texts[0].children ?? []).length, 2)
  assert.equal(selectNodes(docRoot, '/page#1/repeat', { docRoot, totalPages: 1 }).length, 0)
})

test('horizontalBoxes: 先行HBox裁断後の最適Table選択で、上の2列行が下の5列テーブルを奪わない', () => {
  const strings = []
  let sid = 0
  const addStr = (label, left, top, right, bottom) => {
    strings.push({
      id: `t${++sid}`,
      kind: 'string',
      label,
      left, top, right, bottom,
      lineHeight: bottom - top,
    })
  }

  // 上の2列行（合計金額）: ギャップは [190..300] の1本のみ
  addStr('合計金額', 141, 250, 190, 264)
  addStr('¥198,000', 300, 248, 390, 269)

  // 下の5列テーブル（ヘッダ + 明細3行、うち1行は品名内に余分なスペースあり）
  const rows = [
    [['項目', 150, 175], ['数量', 301, 322], ['単位', 347, 368], ['単価', 408, 430], ['小計', 498, 518]],
    [['デスクチェア', 42, 130], ['（エルゴ）', 145, 210], ['5', 308, 316], ['脚', 352, 364], ['45,000', 402, 436], ['45,000', 492, 526]],
    [['昇降式デスク', 42, 130], ['5', 308, 316], ['台', 352, 364], ['80,000', 402, 436], ['80,000', 492, 526]],
    [['モニターアーム', 42, 140], ['10', 305, 319], ['個', 352, 364], ['8,000', 406, 434], ['8,000', 496, 524]],
  ]
  let y = 292
  for (const row of rows) {
    for (const [text, l, r] of row) addStr(text, l, y, r, y + 12)
    y += 28
  }

  const pageRoot = buildLayout(strings, [], { width: 595, height: 842 }, 1)
  const docRoot = createDocumentRoot(new Map([[1, pageRoot]]), 1)
  const tables = selectNodes(docRoot, '/page#1/table', { docRoot, totalPages: 1 })
  assert.equal(tables.length, 1, '明細テーブルが1つだけ検出されること')

  const trs = (tables[0].children ?? []).filter(c => c.kind === 'tr')
  assert.equal(trs.length, 4, '合計金額を巻き込まずヘッダ+明細3行の4行になること')
  for (const tr of trs) {
    const tds = (tr.children ?? []).filter(c => c.kind === 'td')
    assert.equal(tds.length, 5, '品名内スペースがあっても全行5列で揃うこと')
  }

  const hboxes = selectNodes(docRoot, '/page#1/hbox', { docRoot, totalPages: 1 })
  assert.equal(hboxes.length, 1, '合計金額行が独立したHBoxとして残ること')
})

test('collectGridVariants: 同構造のgridSizeを1候補へ畳み、構造変化点だけを並べる', () => {
  // 122.6 と 125.8（gap 3.2pt > 12*0.25）は grid=0,1 では 3 列 (2×3)、grid=5 で 125 へ丸まり 2 列 (2×2) に変わる
  const strings = [
    { id: 's1', kind: 'string', label: '項目A', left: 50, top: 100, right: 122.6, bottom: 112, lineHeight: 12 },
    { id: 's2', kind: 'string', label: '数量1', left: 125.8, top: 100, right: 160, bottom: 112, lineHeight: 12 },
    { id: 's3', kind: 'string', label: '1,000', left: 220, top: 100, right: 260, bottom: 112, lineHeight: 12 },
    { id: 's4', kind: 'string', label: '項目B', left: 50, top: 130, right: 122.6, bottom: 142, lineHeight: 12 },
    { id: 's5', kind: 'string', label: '数量2', left: 125.8, top: 130, right: 160, bottom: 142, lineHeight: 12 },
    { id: 's6', kind: 'string', label: '2,000', left: 220, top: 130, right: 260, bottom: 142, lineHeight: 12 },
  ]
  const variants = collectGridVariants(strings, [], { width: 400, height: 300 }, 1, {
    gridSteps: [0, 1, 2, 3, 5],
  })
  assert.ok(variants.length >= 2, '構造変化点が複数候補として分離されること')
  assert.ok(variants.length < 5, '同一構造のgridSizeが重複排除されて畳まれること')
  assert.deepEqual(
    variants.flatMap(v => v.gridSizes).sort((a, b) => a - b),
    [0, 1, 2, 3, 5],
    'すべてのgridStepsがいずれかの候補へ過不足なく分類されること',
  )
  assert.equal(variants[0].gridSize, 0)
  assert.deepEqual(variants[0].tables, ['2×3'])
  assert.ok(variants.some(v => v.tables.join(',') === '2×2'), '大きいgridでの構造変化候補も抽出されること')
  for (const v of variants) {
    assert.equal(v.gridSize, Math.min(...v.gridSizes), '各候補の代表値は最小のgridSizeになること')
  }
})

test('horizontalBoxes: 1行枠の内側ギャップが上下のTable列境界と一致するときだけ透過結合する', () => {
  const strings = []
  const graphics = []
  let sid = 0
  let gid = 0
  const addStr = (label, left, top, right, bottom) => {
    strings.push({ id: `u${++sid}`, kind: 'string', label, left, top, right, bottom, lineHeight: bottom - top })
  }
  const addRect = (left, top, right, bottom, fillColor = '#f3f4f6') => {
    graphics.push({ id: `gr${++gid}`, kind: 'rect', label: '矩形', left, top, right, bottom, fillColor, strokeColor: 'none' })
  }

  // ヘッダー行: 左3列(項目・数量・単位)が1枚の背景rectに包まれている
  addRect(34, 100, 394, 124, '#4b5563')
  addStr('項目', 155, 106, 177, 118)
  addStr('数量', 311, 106, 333, 118)
  addStr('単位', 359, 106, 381, 118)
  addRect(394, 100, 467, 124, '#4b5563')
  addStr('単価', 419, 106, 442, 118)
  addRect(467, 100, 559, 124, '#4b5563')
  addStr('小計', 502, 106, 525, 118)

  // データ行1: 5列すべて素の境界あり
  addStr('デスクチェア', 41, 134, 150, 146)
  addStr('5', 318, 134, 326, 146)
  addStr('脚', 364, 134, 376, 146)
  addStr('45,000', 425, 134, 461, 146)
  addStr('45,000', 517, 134, 552, 146)

  // データ行2: 右2列(単価・小計)が1枚の背景rectに包まれている（format3型）
  addRect(34, 160, 297, 184)
  addStr('昇降式デスク', 41, 166, 140, 178)
  addRect(297, 160, 345, 184)
  addStr('5', 318, 166, 326, 178)
  addRect(345, 160, 394, 184)
  addStr('台', 364, 166, 376, 178)
  addRect(394, 160, 559, 184)
  addStr('80,000', 425, 166, 461, 178)
  addStr('80,000', 517, 166, 552, 178)

  const pageRoot = buildLayout(strings, graphics, { width: 595, height: 400 }, 1)
  const docRoot = createDocumentRoot(new Map([[1, pageRoot]]), 1)
  const tables = selectNodes(docRoot, '/page#1/table', { docRoot, totalPages: 1 })
  assert.equal(tables.length, 1, 'ヘッダー行とデータ行が1つのTableにまとまること')
  const trs = (tables[0].children ?? []).filter(c => c.kind === 'tr')
  assert.equal(trs.length, 3, 'ヘッダー+データ2行の3行になること')
  for (const tr of trs) {
    assert.equal((tr.children ?? []).filter(c => c.kind === 'td').length, 5, '全行5列に揃うこと')
  }

  // 独立した2枚の1行枠（素の列境界がどの行にもない）は勝手にTableにならないこと
  const g2 = [
    { id: 'b1', kind: 'rect', label: '矩形', left: 40, top: 50, right: 300, bottom: 80, fillColor: '#eee', strokeColor: '#000' },
    { id: 'b2', kind: 'rect', label: '矩形', left: 40, top: 90, right: 300, bottom: 120, fillColor: '#eee', strokeColor: '#000' },
  ]
  const s2 = [
    { id: 'x0', kind: 'string', label: 'タイトル', left: 10, top: 10, right: 380, bottom: 24, lineHeight: 14 },
    { id: 'x1', kind: 'string', label: '宛先', left: 50, top: 58, right: 80, bottom: 70, lineHeight: 12 },
    { id: 'x2', kind: 'string', label: '山田太郎', left: 140, top: 58, right: 200, bottom: 70, lineHeight: 12 },
    { id: 'x3', kind: 'string', label: '住所', left: 50, top: 98, right: 80, bottom: 110, lineHeight: 12 },
    { id: 'x4', kind: 'string', label: '東京都渋谷区', left: 140, top: 98, right: 220, bottom: 110, lineHeight: 12 },
  ]
  const root2 = buildLayout(s2, g2, { width: 400, height: 200 }, 1)
  const doc2 = createDocumentRoot(new Map([[1, root2]]), 1)
  assert.equal(selectNodes(doc2, '/page#1/table', { docRoot: doc2, totalPages: 1 }).length, 0, '素の列境界がない独立2枠はTableに誤結合しないこと')
})

test('frames: 角に2pt以内の隙間や同軸1pt割れがあっても枠線として閉じ、孤立縦線がVBoxを塞がない', () => {
  // 左辺 x=34、上辺・下辺は x=36..480 と 481..559（角が2pt空き、途中が1pt割れ）、右辺 x=559
  const graphics = [
    { id: 'l1', kind: 'rect', label: '矩形', left: 34, top: 100, right: 34.5, bottom: 200, fillColor: '#4b5563', strokeColor: 'none' },
    { id: 'r1', kind: 'rect', label: '矩形', left: 558.5, top: 100, right: 559, bottom: 200, fillColor: '#4b5563', strokeColor: 'none' },
    { id: 't1', kind: 'rect', label: '矩形', left: 36, top: 100, right: 480, bottom: 100.5, fillColor: '#4b5563', strokeColor: 'none' },
    { id: 't2', kind: 'rect', label: '矩形', left: 481, top: 100, right: 559, bottom: 100.5, fillColor: '#4b5563', strokeColor: 'none' },
    { id: 'b1', kind: 'rect', label: '矩形', left: 36, top: 199.5, right: 559, bottom: 200, fillColor: '#4b5563', strokeColor: 'none' },
  ]
  const strings = [
    { id: 'f1', kind: 'string', label: '品名A', left: 50, top: 120, right: 120, bottom: 132, lineHeight: 12 },
    { id: 'f2', kind: 'string', label: '1,000', left: 490, top: 120, right: 540, bottom: 132, lineHeight: 12 },
    { id: 'f3', kind: 'string', label: '品名B', left: 50, top: 160, right: 120, bottom: 172, lineHeight: 12 },
    { id: 'f4', kind: 'string', label: '2,000', left: 490, top: 160, right: 540, bottom: 172, lineHeight: 12 },
  ]
  const pageRoot = buildLayout(strings, graphics, { width: 595, height: 300 }, 1, { gridSize: 1 })
  const docRoot = createDocumentRoot(new Map([[1, pageRoot]]), 1)
  const tables = selectNodes(docRoot, '/page#1//table', { docRoot, totalPages: 1 })
  assert.equal(tables.length, 1, '外枠が閉じて中の2行がTableとして検出されること')
  assert.equal((tables[0].children ?? []).filter(c => c.kind === 'tr').length, 2)

  // アンチエイリアス由来の3層密着太線（0.48pt×3）で極小枠線や未吸収太線が発生しないこと
  const aaGraphics = [
    { id: 'at1', kind: 'rect', label: '矩形', left: 100, top: 31.67, right: 300, bottom: 32.15, fillColor: '#d6d6d6', strokeColor: 'none' },
    { id: 'at2', kind: 'rect', label: '矩形', left: 99, top: 32.15, right: 301, bottom: 32.63, fillColor: '#666666', strokeColor: 'none' },
    { id: 'at3', kind: 'rect', label: '矩形', left: 100, top: 32.63, right: 300, bottom: 33.11, fillColor: '#adadad', strokeColor: 'none' },
    { id: 'ab1', kind: 'rect', label: '矩形', left: 99, top: 65.74, right: 301, bottom: 66.70, fillColor: '#666666', strokeColor: 'none' },
    { id: 'al1', kind: 'rect', label: '矩形', left: 98.52, top: 33.11, right: 99.00, bottom: 65.74, fillColor: '#adadad', strokeColor: 'none' },
    { id: 'al2', kind: 'rect', label: '矩形', left: 99.00, top: 32.63, right: 99.48, bottom: 65.74, fillColor: '#666666', strokeColor: 'none' },
    { id: 'al3', kind: 'rect', label: '矩形', left: 99.48, top: 33.11, right: 99.96, bottom: 65.74, fillColor: '#d6d6d6', strokeColor: 'none' },
    { id: 'ar1', kind: 'rect', label: '矩形', left: 300.04, top: 33.11, right: 300.52, fillColor: '#adadad', bottom: 65.74, strokeColor: 'none' },
    { id: 'ar2', kind: 'rect', label: '矩形', left: 300.52, top: 32.63, right: 301.00, fillColor: '#666666', bottom: 65.74, strokeColor: 'none' },
    { id: 'ar3', kind: 'rect', label: '矩形', left: 301.00, top: 33.11, right: 301.48, fillColor: '#d6d6d6', bottom: 65.74, strokeColor: 'none' },
  ]
  const aaStrings = [
    { id: 'as1', kind: 'string', label: 'F3', left: 140, top: 44, right: 160, bottom: 56, lineHeight: 12 },
    { id: 'as2', kind: 'string', label: 'オフィス備品発注', left: 170, top: 44, right: 270, bottom: 56, lineHeight: 12 },
  ]
  const aaRoot = buildLayout(aaStrings, aaGraphics, { width: 400, height: 120 }, 1, { gridSize: 0 })
  const aaDoc = createDocumentRoot(new Map([[1, aaRoot]]), 1)
  const aaFrames = selectNodes(aaDoc, '/page#1//frame', { docRoot: aaDoc, totalPages: 1 })
  const aaRects = selectNodes(aaDoc, '/page#1//rect', { docRoot: aaDoc, totalPages: 1 })
  assert.equal(aaFrames.length, 1, '多重アンチエイリアス線から単一の枠線だけが作られること')
  assert.equal(aaRects.length, 0, '枠線を構成した多重太線がすべて吸収されること')
})

test('primitives: 枠線つき矩形(rect)はストローク中心線BBになり隣接セルが重ならずTable化できる（罫線ruleは線幅を維持）', () => {
  const viewport = { width: 200, height: 200, transform: [1, 0, 0, 1, 0, 0] }
  const collector = graphicsCollector(viewport)
  // packed constructPath: 0=moveTo, 1=lineTo, 4=closePath
  const rectPath = (x1, y1, x2, y2) => new Float32Array([0, x1, y1, 1, x2, y1, 1, x2, y2, 1, x1, y2, 4])
  const linePath = (x1, y1, x2, y2) => new Float32Array([0, x1, y1, 1, x2, y2])
  const fnArray = [
    OPS.setLineWidth,
    OPS.constructPath, OPS.constructPath,
    OPS.constructPath, OPS.constructPath,
    OPS.constructPath,
  ]
  const argsArray = [
    [2],
    [OPS.stroke, [rectPath(10, 20, 50, 40)]],
    [OPS.stroke, [rectPath(50, 20, 90, 40)]],
    [OPS.fillStroke, [rectPath(10, 40, 50, 60)]],
    [OPS.fillStroke, [rectPath(50, 40, 90, 60)]],
    [OPS.stroke, [linePath(10, 80, 90, 80)]],
  ]
  const list = { fnArray, argsArray }
  for (let i = 0; i < fnArray.length; i++) collector.visit(i, list)

  const rects = collector.boxes.filter(b => b.kind === 'rect')
  const rules = collector.boxes.filter(b => b.kind === 'rule')
  assert.equal(rects.length, 4)
  assert.equal(rects[0].right, 50, 'rect 右端が線幅で膨らまないこと')
  assert.equal(rects[1].left, 50, '隣接 rect 左端とちょうど接すること')
  assert.equal(rects[0].bottom, 40)
  assert.equal(rects[2].top, 40)
  assert.equal(rules.length, 1)
  assert.equal(rules[0].top, 79, 'rule はストローク幅の半分(1pt)を維持すること')
  assert.equal(rules[0].bottom, 81)

  const strings = [
    { id: 'c1', kind: 'string', label: 'A', left: 20, top: 25, right: 30, bottom: 35, lineHeight: 10 },
    { id: 'c2', kind: 'string', label: 'B', left: 60, top: 25, right: 70, bottom: 35, lineHeight: 10 },
    { id: 'c3', kind: 'string', label: 'C', left: 20, top: 45, right: 30, bottom: 55, lineHeight: 10 },
    { id: 'c4', kind: 'string', label: 'D', left: 60, top: 45, right: 70, bottom: 55, lineHeight: 10 },
  ]
  const pageRoot = buildLayout(strings, rects, { width: 200, height: 200 }, 1, { gridSize: 0 })
  const docRoot = createDocumentRoot(new Map([[1, pageRoot]]), 1)
  const tables = selectNodes(docRoot, '/page#1//table', { docRoot, totalPages: 1 })
  assert.equal(tables.length, 1, '隣接する枠線つき矩形グリッドがgrid=0でTable化されること')
  assert.equal((tables[0].children ?? []).filter(c => c.kind === 'tr').length, 2)
})

test('joinAdjacent(path): 句読点つきアウトライン文字は結合しつつ、段差パス連鎖の縦膨張・枠跨ぎ・大図形による小文字吸収を防ぐ', () => {
  // 1) アウトライン文字「漢、漢」（h=10 + h=2 + h=10）は 1 本に結合されること
  const textPaths = [
    new Box({ id: 'g1', kind: 'path', label: 'パス', left: 10, top: 100, right: 20, bottom: 110, children: [] }),
    new Box({ id: 'g2', kind: 'path', label: 'パス', left: 22, top: 108, right: 24, bottom: 110, children: [] }),
    new Box({ id: 'g3', kind: 'path', label: 'パス', left: 30, top: 100, right: 40, bottom: 110, children: [] }),
  ]
  const joinedText = joinAdjacent(textPaths)
  assert.equal(joinedText.length, 1, '漢、漢が1つのパスに結合されること')

  // 2) 下端が階段状に 10pt ずつズレる図形列（h=24）が雪だるま式に縦膨張しないこと
  const stairs = [
    new Box({ id: 'd1', kind: 'path', label: 'パス', left: 10, top: 100, right: 34, bottom: 124, children: [] }),
    new Box({ id: 'd2', kind: 'path', label: 'パス', left: 36, top: 110, right: 60, bottom: 134, children: [] }),
    new Box({ id: 'd3', kind: 'path', label: 'パス', left: 62, top: 120, right: 86, bottom: 144, children: [] }),
    new Box({ id: 'd4', kind: 'path', label: 'パス', left: 88, top: 130, right: 112, bottom: 154, children: [] }),
  ]
  const joinedStairs = joinAdjacent(stairs)
  assert.ok(Math.max(...joinedStairs.map(b => b.height)) <= 30, '階段状パスの連鎖で縦幅が暴走膨張しないこと')

  // 3) 背の高いタブ（h=48）と横の小文字（h=8）、および枠・縦罫線を挟んだ別領域のパスを結合しないこと
  const tabAndText = [
    new Box({ id: 't1', kind: 'path', label: 'パス', left: 0, top: 200, right: 20, bottom: 248, children: [] }),
    new Box({ id: 't2', kind: 'path', label: 'パス', left: 30, top: 240, right: 38, bottom: 248, children: [] }),
    new Box({ id: 't3', kind: 'path', label: 'パス', left: 40, top: 240, right: 48, bottom: 248, children: [] }),
  ]
  const container = new Box({ id: 'r1', kind: 'rect', label: '矩形', left: 28, top: 230, right: 100, bottom: 260 })
  const joinedBlocked = joinAdjacent(tabAndText, [], [container])
  assert.equal(joinedBlocked.length, 2, '左端タブと枠内テキストが結合されず2塊に分かれること')
})

let passed = 0
for (const { name, fn } of tests) {
  try {
    await fn()
    console.log(`PASS ${name}`)
    passed++
  } catch (err) {
    console.error(`FAIL ${name}`)
    console.error(err)
    process.exitCode = 1
  }
}
console.log(`\nSummary: ${passed}/${tests.length} test(s) passed`)

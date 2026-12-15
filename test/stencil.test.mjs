import assert from 'node:assert/strict'
import { parseDateMs, parseNumberValue, parseTypedValue } from '../src/layout/valueType.js'
import { evaluateComputed, evaluateStencil, evaluateTransform, evaluateValidations, toCsv } from '../src/stencil.js'

let passed = 0
async function test(name, fn) {
  await fn()
  passed++
  console.log('PASS', name)
}

function strNode(id, label, valueType = 'string') {
  return { id, kind: 'string', label, valueType }
}

await test('型変換: date → ms / number → 数値 / string → 文字列', () => {
  assert.equal(parseDateMs('2026/01/05'), new Date(2026, 0, 5, 0, 0, 0, 0).getTime())
  assert.equal(parseDateMs('2026年1月5日 14:30'), new Date(2026, 0, 5, 14, 30, 0, 0).getTime())
  assert.equal(parseDateMs('令和7年1月5日'), new Date(2025, 0, 5, 0, 0, 0, 0).getTime())
  assert.equal(parseDateMs('R7.1.5'), new Date(2025, 0, 5, 0, 0, 0, 0).getTime())
  assert.equal(parseDateMs('2026年1月'), new Date(2026, 0, 1, 0, 0, 0, 0).getTime())
  // 年なし日付は ms にせず文字列のまま返す
  assert.equal(parseDateMs('1月5日'), null)
  assert.equal(parseTypedValue('1月5日'), '1月5日')

  assert.equal(parseNumberValue('￥3,339'), 3339)
  assert.equal(parseNumberValue('▲2,505円'), -2505)
  assert.equal(parseNumberValue('-1,200.5'), -1200.5)
  assert.equal(parseTypedValue('￥42,927'), 42927)
  assert.equal(parseTypedValue('テスト文字列'), 'テスト文字列')
})

await test('value-of: regexp 切り出し・空白 notmatch・フォールバック', () => {
  const page1 = {
    id: 'page',
    kind: 'page',
    label: '1ページ',
    children: [
      { id: 'c1', kind: 'td', children: [strNode('s1', '   ')] },
      { id: 'c2', kind: 'td', children: [strNode('s2', '請求番号: INV-2026-01')] },
      { id: 'c3', kind: 'td', children: [strNode('s3', '合計 ￥12,800')] },
    ],
  }

  const stencil = {
    version: 2,
    gridSize: 0,
    root: {
      kind: 'properties',
      properties: {
        invoiceNo: [
          { kind: 'value-of', select: '/page#1/td[1]' },
          { kind: 'value-of', select: '/page#1/td[2]', regexp: '請求番号[:：\\s]*([A-Z0-9-]+)' },
        ],
        total: { kind: 'value-of', select: '/page#1/td[3]', regexp: '([￥¥][\\d,]+円?)' },
        missing: { kind: 'value-of', select: '/page#1/td[99]' },
      },
    },
  }

  const out = evaluateStencil(stencil, new Map([[1, page1]]), 1)
  assert.deepEqual(out, {
    invoiceNo: 'INV-2026-01',
    total: 12800,
    missing: null,
  })
})

await test('apply-as-array: required + regexp によるヘッダー・空行・小計行の自動除外と分岐', () => {
  const mkRow = (id, cells) => ({
    id,
    kind: 'tr',
    children: cells.map((text, idx) => ({
      id: `${id}-td${idx}`,
      kind: 'td',
      children: text ? [strNode(`${id}-s${idx}`, text)] : [],
    })),
  })

  const page1 = {
    id: 'page',
    kind: 'page',
    label: '1ページ',
    children: [
      {
        id: 't1',
        kind: 'table',
        children: [
          mkRow('r1', ['日付', '品名', '金額']),
          mkRow('r2', ['2026/01/05', 'りんご', '￥300']),
          mkRow('r3', ['', '', '']),
          mkRow('r4', ['2026/01/06', 'みかん', '▲150円']),
          mkRow('r5', ['合計', '', '￥150']),
        ],
      },
    ],
  }

  const stencil = {
    version: 2,
    gridSize: 0,
    root: {
      kind: 'properties',
      properties: {
        items: {
          kind: 'apply-as-array',
          select: '/page#1/table/tr',
          templates: [
            {
              match: 'tr',
              kind: 'properties',
              properties: {
                date: { kind: 'value-of', select: 'td[1]', regexp: '^20\\d{2}/\\d{2}/\\d{2}$', required: true },
                name: { kind: 'value-of', select: 'td[2]', required: true },
                amount: { kind: 'value-of', select: 'td[3]', required: true },
              },
            },
          ],
        },
      },
    },
  }

  const out = evaluateStencil(stencil, new Map([[1, page1]]), 1)
  assert.deepEqual(out, {
    items: [
      { date: new Date(2026, 0, 5).getTime(), name: 'りんご', amount: 300 },
      { date: new Date(2026, 0, 6).getTime(), name: 'みかん', amount: -150 },
    ],
  })
})

await test('apply-as-properties: ブロックのテンプレート適用・マージ・レイアウト分岐', () => {
  const page1 = {
    id: 'page',
    kind: 'page',
    label: '1ページ',
    children: [
      {
        id: 'b1',
        kind: 'rect',
        children: [strNode('s1', '〇〇株式会社'), strNode('s2', 'TEL 03-1111-2222')],
      },
      {
        id: 'b2',
        kind: 'rect',
        children: [strNode('s3', '発行日 2026/01/05')],
      },
    ],
  }

  const stencil = {
    version: 2,
    gridSize: 0,
    root: {
      kind: 'properties',
      properties: {
        meta: {
          kind: 'apply-as-properties',
          select: '/page#1/rect',
          templates: [
            {
              kind: 'properties',
              properties: {
                issuer: { kind: 'value-of', select: 'string[1]', regexp: '株式会社', required: true },
                tel: { kind: 'value-of', select: 'string[2]', regexp: 'TEL\\s*([\\d-]+)' },
              },
            },
            {
              kind: 'properties',
              properties: {
                issuedAt: { kind: 'value-of', select: 'string[1]', regexp: '発行日\\s*(20\\d{2}/\\d{2}/\\d{2})', required: true },
              },
            },
          ],
        },
      },
    },
  }

  const out = evaluateStencil(stencil, new Map([[1, page1]]), 1)
  assert.deepEqual(out, {
    meta: {
      issuer: '株式会社',
      tel: '03-1111-2222',
      issuedAt: new Date(2026, 0, 5).getTime(),
    },
  })
})

await test('toCsv: オブジェクト配列の CSV 変換とエスケープ', () => {
  const csv = toCsv([
    { name: 'Item A', amount: 1200, note: 'hello, "world"' },
    { name: 'Item B', amount: 3400, note: 'line1\nline2' },
  ])
  assert.equal(csv, 'name,amount,note\r\nItem A,1200,"hello, ""world"""\r\nItem B,3400,"line1\nline2"')
})

await test('treeQuery: = / ^= / $= 述語によるラベル一致抽出とクォート内記号保護', () => {
  const mkRow = (id, label, value) => ({
    id,
    kind: 'tr',
    children: [
      { id: `${id}-1`, kind: 'td', children: [strNode(`${id}-s1`, label)] },
      { id: `${id}-2`, kind: 'td', children: [strNode(`${id}-s2`, value, 'number')] },
    ],
  })
  const page2 = {
    id: 'page2',
    kind: 'page',
    label: '2ページ',
    children: [
      {
        id: 'tbl',
        kind: 'table',
        children: [
          mkRow('r1', '料金', '￥62,407'),
          mkRow('r2', '配送料', '￥62,407'),
          mkRow('r3', 'プロモーション/調整', '￥2,780'),
          mkRow('r4', '開始残高: 12月29日', '￥42,927'),
          mkRow('r5', '売り上げ', '￥65,399'),
        ],
      },
    ],
  }

  const stencil = {
    version: 2,
    gridSize: 0,
    root: {
      kind: 'properties',
      properties: {
        fee: { kind: 'value-of', select: '/page#2//table/tr[td[1]="配送料"]/td[2]' },
        promo: { kind: 'value-of', select: '/page#2//table/tr[td[1]="プロモーション/調整"]/td[2]' },
        singleQuoted: { kind: 'value-of', select: "/page#2//table/tr[td[1]='料金']/td[2]" },
        startsWith: { kind: 'value-of', select: '/page#2//table/tr[td[1]^="開始残高"]/td[2]' },
        endsWith: { kind: 'value-of', select: '/page#2//table/tr[td[1]$="調整"]/td[2]' },
        selfMatch: { kind: 'value-of', select: '/page#2//table/tr/td[.="売り上げ"]' },
        missing: { kind: 'value-of', select: '/page#2//table/tr[td[1]^="存在しない"]/td[2]' },
      },
    },
  }

  const out = evaluateStencil(stencil, new Map([[2, page2]]), 2)
  assert.deepEqual(out, {
    fee: 62407,
    promo: 2780,
    singleQuoted: 62407,
    startsWith: 42927,
    endsWith: 2780,
    selfMatch: '売り上げ',
    missing: null,
  })

  const filtered = evaluateStencil({
    version: 2,
    gridSize: 0,
    root: {
      kind: 'apply-as-array',
      select: '/page#2//table/tr',
      templates: [
        { match: "tr[td[1]!='料金']", kind: 'value-of', select: 'td[2]' },
      ],
    },
  }, new Map([[2, page2]]), 2)
  assert.deepEqual(filtered, [62407, 2780, 42927, 65399])
})

await test('treeQuery: ||（短絡フォールバック）と |（和集合）の使い分け', () => {
  const row5 = {
    id: 'r5',
    kind: 'tr',
    children: [
      { id: 'c1', kind: 'td', children: [strNode('s1', 'A')] },
      { id: 'c2', kind: 'td', children: [strNode('s2', 'B')] },
      { id: 'c3', kind: 'td', children: [strNode('s3', 'C')] },
      { id: 'c4', kind: 'td', children: [strNode('s4', '400', 'number')] },
      { id: 'c5', kind: 'td', children: [strNode('s5', '500', 'number')] },
    ],
  }
  const row4 = {
    id: 'r4',
    kind: 'tr',
    children: [
      { id: 'd1', kind: 'td', children: [strNode('t1', 'A')] },
      { id: 'd2', kind: 'td', children: [strNode('t2', 'B')] },
      { id: 'd3', kind: 'td', children: [strNode('t3', 'C')] },
      { id: 'd4', kind: 'td', children: [strNode('t4', '400', 'number')] },
    ],
  }
  const page = {
    id: 'p1',
    kind: 'page',
    label: '1ページ',
    children: [{ id: 'tbl', kind: 'table', children: [row5, row4] }],
  }
  const stencil = {
    version: 2,
    gridSize: 0,
    root: {
      kind: 'properties',
      properties: {
        // || は左辺がヒットすれば左辺のみ返す
        fallbackBothExist: { kind: 'value-of', select: '/page#1/table/tr[1]/td[5] || /page#1/table/tr[1]/td[4]' },
        // || は左辺が空のときだけ右辺を返す
        fallbackLeftMissing: { kind: 'value-of', select: '/page#1/table/tr[2]/td[5] || /page#1/table/tr[2]/td[4]' },
        // | は従来通り和集合（両方ヒットすると連結）
        unionBothExist: { kind: 'value-of', select: '/page#1/table/tr[1]/td[5] | /page#1/table/tr[1]/td[4]' },
      },
    },
  }
  const out = evaluateStencil(stencil, new Map([[1, page]]), 1)
  assert.deepEqual(out, {
    fallbackBothExist: 500,
    fallbackLeftMissing: 400,
    unionBothExist: '500 400',
  })
})

await test('validations: { "式": "ラベル" } 形式の検算と空ラベル補完・エラー処理', async () => {
  const data = {
    summary: { sales: 300, start: 100, end: 400 },
    items: [{ payout: 100, delta: 100 }, { payout: 200, delta: 200 }],
  }
  const results = await evaluateValidations(data, {
    '$sum(items.payout) = summary.sales': '売上検算',
    'summary.start + $sum(items.delta) = summary.end': '',
    '$count(items) > 5': '件数チェック',
    'invalid(((': '構文エラー例',
  })
  assert.equal(results.length, 4)
  assert.deepEqual(results[0], { expr: '$sum(items.payout) = summary.sales', label: '売上検算', ok: true, value: true })
  assert.deepEqual(results[1], {
    expr: 'summary.start + $sum(items.delta) = summary.end',
    label: 'summary.start + $sum(items.delta) = summary.end',
    ok: true,
    value: true,
  })
  assert.equal(results[2].label, '件数チェック')
  assert.equal(results[2].ok, false)
  assert.equal(results[3].label, '構文エラー例')
  assert.equal(results[3].ok, false)
  assert.ok(results[3].error)
})

await test('validations: $n / $nsum ヘルパーと条件付きブロックネスト', async () => {
  const data = {
    summary: { cash: null, bank: 500, paid: 500, sales: 300 },
    detail: null,
    items: [
      { payout: 100, payin: null, delta: 100 },
      { payout: 200, payin: null, delta: 200 },
      { payout: null, payin: -500, delta: -500 },
    ],
  }
  const results = await evaluateValidations(data, {
    '$n(summary.cash) + $n(summary.bank) = $n(summary.paid)': '支払合計',
    '$nsum(items.payout) + $nsum(items.payin) = $nsum(items.delta)': '明細検算',
    '$nsum(items.missing) = 0': '空配列は0',
    'summary': {
      '$nsum(items.payout) = summary.sales': '売上一致',
    },
    'detail': {
      'detail.fee = 999999': 'detailがnullなのでスキップされるはず',
    },
  })
  assert.equal(results.length, 4)
  assert.deepEqual(results.map(r => [r.label, r.ok]), [
    ['支払合計', true],
    ['明細検算', true],
    ['空配列は0', true],
    ['売上一致', true],
  ])
})

await test('computed: 順番評価・ネストパス・validations/transform からの参照', async () => {
  const extracted = {
    summary: { base: 1000, boost: null },
    items: [{ amount: 600 }, { amount: 400 }],
  }
  const withComputed = await evaluateComputed(extracted, {
    '$n(summary.base) + $n(summary.boost)': 'summary.total',
    '$nsum(items.amount)': 'itemsTotal',
    'summary.total - itemsTotal': 'diff',
  })
  assert.equal(extracted.summary.total, undefined)
  assert.equal(withComputed.summary.total, 1000)
  assert.equal(withComputed.itemsTotal, 1000)
  assert.equal(withComputed.diff, 0)

  const valResults = await evaluateValidations(withComputed, {
    'diff = 0': '差額ゼロ',
  })
  assert.deepEqual(valResults.map(r => [r.label, r.ok]), [['差額ゼロ', true]])

  const transformed = await evaluateTransform(withComputed, [
    'items.{',
    '  "amount": amount,',
    '  "total": $$.summary.total',
    '}',
  ])
  assert.deepEqual(JSON.parse(JSON.stringify(transformed)), [
    { amount: 600, total: 1000 },
    { amount: 400, total: 1000 },
  ])
})

await test('$parseDate: 日本語・午前/午後・曜日・年なし・年またぎのミリ秒変換', async () => {
  const data = {
    dmcPeriod: '2025年4月上旬 支払額',
    dmcJanPeriod: '2026年1月上旬 支払額',
    uberPeriod: '2025年12月29日 - 2026年1月5日',
  }
  const out = await evaluateTransform(data, [
    '{',
    '  "dmc": $parseDate("04/11 19:13", dmcPeriod),',
    '  "dmcCrossYear": $parseDate("12/31 23:50", dmcJanPeriod),',
    '  "uberJan": $parseDate("1月4日日 午後9時00分", uberPeriod),',
    '  "uberDec": $parseDate("12月29日月 午前4時01分", uberPeriod),',
    '  "noon": $parseDate("1月4日 午後12時30分", 2026),',
    '  "midnight": $parseDate("1月4日 午前12時30分", 2026),',
    '  "era": $parseDate("令和7年4月17日"),',
    '  "passthrough": $parseDate(1744815600000)',
    '}',
  ])
  assert.equal(out.dmc, new Date(2025, 3, 11, 19, 13, 0).getTime())
  assert.equal(out.dmcCrossYear, new Date(2025, 11, 31, 23, 50, 0).getTime())
  assert.equal(out.uberJan, new Date(2026, 0, 4, 21, 0, 0).getTime())
  assert.equal(out.uberDec, new Date(2025, 11, 29, 4, 1, 0).getTime())
  assert.equal(out.noon, new Date(2026, 0, 4, 12, 30, 0).getTime())
  assert.equal(out.midnight, new Date(2026, 0, 4, 0, 30, 0).getTime())
  assert.equal(out.era, new Date(2025, 3, 17, 0, 0, 0).getTime())
  assert.equal(out.passthrough, 1744815600000)
})

console.log(`\nSummary: ${passed} test(s) passed`)

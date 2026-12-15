import assert from 'node:assert/strict'
import { buildCombinedExport, rowsToCsv, scoreRuleMatch } from '../src/client/csvExport.js'

// 1. transform が配列を返す場合 → 結合配列 + output.csv のみ（デフォルトはメタ列なし）
{
  const results = [
    {
      fileName: 'dmc_01.pdf',
      ruleId: 'dmc',
      transformed: [
        { date: '2025-01-05', type: '売上', amount: 12000 },
      ],
    },
    {
      fileName: 'uber_01.pdf',
      ruleId: 'uber',
      transformed: [
        { date: '2025-01-06', type: '売上', amount: 500 },
      ],
    },
  ]

  const { combinedJson, tables } = buildCombinedExport(results)
  assert.ok(Array.isArray(combinedJson))
  assert.equal(combinedJson.length, 2)
  assert.equal(tables.length, 1)
  assert.equal(tables[0].fileName, 'output.csv')
  assert.deepEqual(tables[0].columns, ['date', 'type', 'amount'])

  const csv = rowsToCsv(tables[0].rows, tables[0].columns, { bom: true })
  assert.ok(csv.startsWith('\uFEFFdate,type,amount\r\n'))
  assert.ok(csv.includes('2025-01-05,売上,12000\r\n'))
  assert.ok(csv.includes('2025-01-06,売上,500\r\n'))
}

// 2. transform がオブジェクトを返す場合 → ルートプロパティごとに結合 & <prop>.csv
{
  const results = [
    {
      fileName: 'f1.pdf',
      ruleId: 'dmc',
      transformed: {
        summary: { period: '2025-01', total: 12000 },
        items: [
          { no: 1, amount: 6000 },
          { no: 2, amount: 6000 },
        ],
      },
    },
    {
      fileName: 'f2.pdf',
      ruleId: 'dmc',
      transformed: {
        summary: { period: '2025-02', total: 8000 },
        items: [
          { no: 1, amount: 8000 },
        ],
      },
    },
  ]

  const { combinedJson, tables } = buildCombinedExport(results)
  assert.equal(combinedJson.summary.length, 2)
  assert.equal(combinedJson.items.length, 3)
  assert.deepEqual(tables.map(t => t.fileName), ['summary.csv', 'items.csv'])
  assert.deepEqual(tables[0].columns, ['period', 'total'])
  assert.deepEqual(tables[1].columns, ['no', 'amount'])

  // includeMeta: true オプションで _file, _rule 列を付与できる
  const withMeta = buildCombinedExport(results, { includeMeta: true })
  assert.deepEqual(withMeta.tables[0].columns, ['_file', '_rule', 'period', 'total'])
}

// 3. RFC 4180 エスケープ
{
  const escaped = rowsToCsv([{ a: 'hello, "world"\nline2' }], ['a'], { bom: false })
  assert.equal(escaped, 'a\r\n"hello, ""world""\nline2"\r\n')
}

// 4. ルールマッチスコア
{
  assert.ok(
    scoreRuleMatch({ 支払額: { 合計: 1000 }, items: [{ a: 1 }] }, [{ ok: true }]) >
    scoreRuleMatch({ 支払額: { 合計: null }, items: [] }, [{ ok: false }])
  )
}

console.log('PASS: client-export.test.mjs')

import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Box, buildLayout } from '../src/layout/index.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
const updateMode = args.includes('--update')
const targetArg = args.find(a => !a.startsWith('-'))
  ?? args.find(a => a.startsWith('--dir='))?.slice('--dir='.length)
  ?? args.find(a => a.startsWith('--fixture='))?.slice('--fixture='.length)
  ?? process.env.PDFSTENCIL_FIXTURES_DIR
  ?? process.env.PDFSTENCIL_SAMPLE_DIR
  ?? resolve(root, '..', 'ubertax_sample')
const targetPath = resolve(root, targetArg)
const COORD_EPSILON = 1e-9

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function approxEqual(a, b) {
  return typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= COORD_EPSILON
}

function summarizeNode(node) {
  if (!node || typeof node !== 'object') return String(node)
  const parts = [node.kind ?? '?']
  if (node.id) parts.push(`id=${node.id}`)
  if (node.label) parts.push(`label=${JSON.stringify(node.label)}`)
  if (node.layout) parts.push(`layout=${node.layout}`)
  return `{${parts.join(', ')}}`
}

function diffValues(expected, actual, path, diffs) {
  if (Object.is(expected, actual) || approxEqual(expected, actual)) return

  if (Array.isArray(expected) && Array.isArray(actual)) {
    const maxLen = Math.max(expected.length, actual.length)
    if (expected.length !== actual.length) {
      diffs.push({
        path,
        type: 'length',
        expected: expected.length,
        actual: actual.length,
      })
    }
    const commonLen = Math.min(expected.length, actual.length)
    for (let i = 0; i < commonLen; i++) {
      diffValues(expected[i], actual[i], `${path}[${i}]`, diffs)
    }
    for (let i = commonLen; i < maxLen; i++) {
      if (i >= expected.length) {
        diffs.push({ path: `${path}[${i}]`, type: 'added', actual: summarizeNode(actual[i]) })
      } else {
        diffs.push({ path: `${path}[${i}]`, type: 'removed', expected: summarizeNode(expected[i]) })
      }
    }
    return
  }

  if (isPlainObject(expected) && isPlainObject(actual)) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)])
    for (const key of keys) {
      if (key === 'children') continue
      const inExp = Object.prototype.hasOwnProperty.call(expected, key)
      const inAct = Object.prototype.hasOwnProperty.call(actual, key)
      if (!inExp) {
        diffs.push({ path: `${path}.${key}`, type: 'added-prop', actual: actual[key] })
      } else if (!inAct) {
        diffs.push({ path: `${path}.${key}`, type: 'removed-prop', expected: expected[key] })
      } else {
        diffValues(expected[key], actual[key], `${path}.${key}`, diffs)
      }
    }
    const expChildren = expected.children ?? []
    const actChildren = actual.children ?? []
    if (expChildren.length || actChildren.length) {
      if (expChildren.length !== actChildren.length) {
        diffs.push({
          path: `${path}/children`,
          type: 'children-count',
          expected: expChildren.length,
          actual: actChildren.length,
        })
      }
      const common = Math.min(expChildren.length, actChildren.length)
      for (let i = 0; i < common; i++) {
        const tag = actChildren[i]?.kind ?? expChildren[i]?.kind ?? 'node'
        diffValues(expChildren[i], actChildren[i], `${path}/${tag}[${i}]`, diffs)
      }
      for (let i = common; i < Math.max(expChildren.length, actChildren.length); i++) {
        if (i >= expChildren.length) {
          diffs.push({ path: `${path}/children[${i}]`, type: 'added-node', actual: summarizeNode(actChildren[i]) })
        } else {
          diffs.push({ path: `${path}/children[${i}]`, type: 'removed-node', expected: summarizeNode(expChildren[i]) })
        }
      }
    }
    return
  }

  diffs.push({ path, type: 'changed', expected, actual })
}

function countNodes(node) {
  if (!node) return 0
  return 1 + (node.children ?? []).reduce((sum, child) => sum + countNodes(child), 0)
}

function assertAllBoxInstances(node, path = '/page', nonBoxes = []) {
  if (!(node instanceof Box)) nonBoxes.push(path)
  for (let i = 0; i < (node?.children?.length ?? 0); i++) {
    const child = node.children[i]
    assertAllBoxInstances(child, `${path}/${child?.kind ?? '?'}[${i}]`, nonBoxes)
  }
  return nonBoxes
}

function formatDiff(d) {
  switch (d.type) {
    case 'changed':
      return `  ~ ${d.path}: ${JSON.stringify(d.expected)} -> ${JSON.stringify(d.actual)}`
    case 'added-prop':
      return `  + ${d.path}: ${JSON.stringify(d.actual)}`
    case 'removed-prop':
      return `  - ${d.path}: ${JSON.stringify(d.expected)}`
    case 'children-count':
    case 'length':
      return `  # ${d.path}: count ${d.expected} -> ${d.actual}`
    case 'added-node':
    case 'added':
      return `  + ${d.path}: ${d.actual}`
    case 'removed-node':
    case 'removed':
      return `  - ${d.path}: ${d.expected}`
    default:
      return `  ? ${d.path}: ${JSON.stringify(d)}`
  }
}

async function collectFixtureFiles(p) {
  const info = await stat(p)
  if (info.isFile()) return p.endsWith('.json') ? [p] : []
  const out = []
  const entries = await readdir(p, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name, 'ja'))
  for (const entry of entries) {
    if (entry.name === 'extra' || entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = join(p, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await collectFixtureFiles(full)))
    } else if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== 'stencil-rule.json') {
      out.push(full)
    }
  }
  return out
}

if (!existsSync(targetPath)) {
  console.log(`SKIP: fixture path not found (${targetPath})`)
  console.log('Usage: npm run test:layout -- <fixture-dir-or-file> [--update]')
  process.exit(0)
}

const files = await collectFixtureFiles(targetPath)
if (!files.length) {
  console.log(`SKIP: no fixture JSON files found in ${targetPath}`)
  process.exit(0)
}

let totalFiles = 0
let totalPages = 0
let totalDiffs = 0

for (const fullPath of files) {
  const fixture = JSON.parse(await readFile(fullPath, 'utf8'))
  if (!Array.isArray(fixture?.pages) || !fixture.pages.every(p => p?.input && p?.expected)) continue
  totalFiles++
  const relLabel = relative(targetPath, fullPath) || fullPath
  let fileDiffs = 0
  let updated = false

  for (const page of fixture.pages) {
    totalPages++
    const { strings, graphics, viewport, pageNumber } = page.input
    const actualRaw = buildLayout(structuredClone(strings), structuredClone(graphics), viewport, pageNumber)
    const nonBoxes = assertAllBoxInstances(actualRaw)
    if (nonBoxes.length) {
      totalDiffs += nonBoxes.length
      console.log(`\nNON-BOX ${fixture.fileName} (p.${pageNumber}): ${nonBoxes.length} node(s) are not Box instances:`)
      for (const p of nonBoxes.slice(0, 10)) console.log(`  ! ${p}`)
    }
    const actual = JSON.parse(JSON.stringify(actualRaw))
    const diffs = []
    diffValues(page.expected, actual, `/page`, diffs)

    if (diffs.length) {
      fileDiffs += diffs.length
      totalDiffs += diffs.length
      console.log(`\nDIFF ${fixture.fileName} (p.${pageNumber}): ${diffs.length} difference(s)`)
      for (const d of diffs.slice(0, 30)) console.log(formatDiff(d))
      if (diffs.length > 30) console.log(`  ... and ${diffs.length - 30} more`)
      if (updateMode) {
        page.expected = actual
        updated = true
      }
    } else {
      console.log(`PASS ${fixture.fileName} (p.${pageNumber}) [${countNodes(actual)} nodes]`)
    }
  }

  if (updateMode && updated) {
    await writeFile(fullPath, JSON.stringify(fixture, null, 2) + '\n', 'utf8')
    console.log(`UPDATED ${relLabel}`)
  }
}

console.log(`\nSummary: ${totalFiles} files, ${totalPages} pages, ${totalDiffs} diff(s)`)
if (totalDiffs > 0 && !updateMode) {
  process.exitCode = 1
}

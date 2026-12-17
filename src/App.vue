<script setup>
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { getDocument, GlobalWorkerOptions, PasswordResponses } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import PdfPage from './PdfPage.vue'
import { createEmptyStencil } from './stencil.js'
import {
  buildLayout,
  createDefaultLayoutPipeline,
  createDefaultSimplifyOptions,
  SIMPLIFY_STEPS,
} from './layout/index.js'

GlobalWorkerOptions.workerSrc = workerUrl
const assets = new URL(import.meta.env.BASE_URL + 'pdf-assets/', document.baseURI).href
const picker = ref(null)
const rulePicker = ref(null)
const pdf = shallowRef(null)
const fileName = ref('')
const page = ref(1)
const loading = ref(false)
const error = ref('')
const ruleError = ref('')
const unlock = shallowRef(null)
const password = ref('')
const prompt = ref('')
const rule = ref(createEmptyStencil(0))
const gridSize = ref(0)
const layoutPipeline = ref(createDefaultLayoutPipeline())
const simplifyOptions = ref(createDefaultSimplifyOptions())
const layoutSnapKeys = SIMPLIFY_STEPS.filter(s => s.affectsLayout).map(s => s.key)
const pageRoots = shallowRef(new Map())
const pageRawInputs = shallowRef(new Map())
let generation = 0
let task

async function openFile(file) {
  if (!file) return
  const current = ++generation
  pdf.value = null
  unlock.value = null
  password.value = ''
  error.value = ''
  fileName.value = file.name
  page.value = 1
  pageRoots.value = new Map()
  pageRawInputs.value = new Map()
  loading.value = true
  const previous = task
  task = null
  try {
    await previous?.destroy()
    const data = await file.arrayBuffer()
    if (current !== generation) return
    task = getDocument({ data, fontExtraProperties: true, cMapUrl: assets + 'cmaps/', cMapPacked: true,
      standardFontDataUrl: assets + 'standard_fonts/', wasmUrl: assets + 'wasm/', iccUrl: assets + 'iccs/' })
    task.onPassword = (submit, reason) => {
      if (current !== generation) return
      unlock.value = submit
      prompt.value = reason === PasswordResponses.INCORRECT_PASSWORD ? 'パスワードが違います。もう一度入力してください。' : 'PDFのパスワードを入力してください。'
    }
    const loaded = await task.promise
    if (current === generation) pdf.value = loaded
  } catch {
    if (current === generation) error.value = 'PDFを開けませんでした。ファイルを確認して、もう一度開いてください。'
  } finally {
    if (current === generation) loading.value = false
  }
}
function submitPassword() {
  const submit = unlock.value
  unlock.value = null
  submit(password.value)
  password.value = ''
}
function recordPageRoot(pageNumber, rootNode, rawInputData) {
  const next = new Map(pageRoots.value)
  next.set(pageNumber, rootNode)
  pageRoots.value = next
  if (rawInputData) {
    const nextRaw = new Map(pageRawInputs.value)
    nextRaw.set(pageNumber, rawInputData)
    pageRawInputs.value = nextRaw
  }
}
function recordPageRootsBatch(entries) {
  if (!entries?.length) return
  const next = new Map(pageRoots.value)
  const nextRaw = new Map(pageRawInputs.value)
  let rawChanged = false
  for (const { pageNumber, rootNode, rawInputData } of entries) {
    next.set(pageNumber, rootNode)
    if (rawInputData) {
      nextRaw.set(pageNumber, rawInputData)
      rawChanged = true
    }
  }
  pageRoots.value = next
  if (rawChanged) pageRawInputs.value = nextRaw
}
function rebuildCachedPageRoots(
  nextGrid = gridSize.value,
  nextPipeline = layoutPipeline.value,
  nextSimplify = simplifyOptions.value,
) {
  const nextRoots = new Map()
  for (const [p, input] of pageRawInputs.value.entries()) {
    nextRoots.set(p, buildLayout(input.strings, input.graphics, input.viewport, input.pageNumber, {
      gridSize: nextGrid,
      pipeline: nextPipeline,
      snapOptions: nextSimplify,
    }))
  }
  pageRoots.value = nextRoots
}
function updateGridSize(next) {
  gridSize.value = next
  rule.value = { ...rule.value, gridSize: next }
  rebuildCachedPageRoots(next, layoutPipeline.value, simplifyOptions.value)
}
function updateLayoutPipeline(next) {
  layoutPipeline.value = next
  rebuildCachedPageRoots(gridSize.value, next, simplifyOptions.value)
}
function updateSimplifyOptions(next) {
  const prev = simplifyOptions.value
  simplifyOptions.value = next
  const snapChanged = layoutSnapKeys.some(key => prev[key] !== next[key])
  if (snapChanged && gridSize.value > 0 && layoutPipeline.value.quantize) {
    rebuildCachedPageRoots(gridSize.value, layoutPipeline.value, next)
  }
}
function saveRule() {
  const payload = { ...rule.value, gridSize: gridSize.value }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'stencil-rule.json'
  a.click()
  URL.revokeObjectURL(url)
}
async function loadRule(file) {
  if (!file) return
  ruleError.value = ''
  try {
    const parsed = JSON.parse(await file.text())
    if (parsed?.version !== 2 || !parsed?.root) throw new Error('Invalid format')
    const nextGrid = Number.isFinite(parsed.gridSize) ? parsed.gridSize : 0
    rule.value = { ...parsed, gridSize: nextGrid }
    if (gridSize.value !== nextGrid) {
      gridSize.value = nextGrid
      rebuildCachedPageRoots(nextGrid)
    }
  } catch {
    ruleError.value = 'Stencil ルールJSON（v2）を読み込めませんでした。'
  }
}
onBeforeUnmount(() => { generation++; task?.destroy() })
</script>

<template>
  <main @dragover.prevent @drop.prevent="openFile($event.dataTransfer.files[0])">
    <header>
      <h1><i class="mark" aria-hidden="true"></i>PDFStencil</h1>
      <div class="header-actions">
        <input ref="rulePicker" type="file" accept=".json,application/json" hidden
          @change="loadRule($event.target.files[0]); $event.target.value = ''">
        <button @click="rulePicker.click()">ルール読込</button>
        <button :disabled="!Object.keys(rule.root?.properties ?? {}).length" @click="saveRule">ルール保存</button>
        <input ref="picker" type="file" accept=".pdf,application/pdf" hidden
          @change="openFile($event.target.files[0]); $event.target.value = ''">
        <button v-if="fileName" class="primary" @click="picker.click()">PDFを開く</button>
      </div>
    </header>
    <p v-if="ruleError" class="header-error" role="alert">{{ ruleError }}</p>
    <section v-if="!fileName" class="empty">
      <div class="paper-icon" aria-hidden="true"><i></i></div>
      <h2>読みたいPDFを開く</h2>
      <p>ここにファイルをドロップできます。</p>
      <button class="primary" @click="picker.click()">PDFを開く</button>
    </section>
    <template v-else>
      <nav aria-label="文書の操作">
        <strong :title="fileName">{{ fileName }}</strong>
        <div v-if="pdf" class="pages">
          <button aria-label="前のページ" :disabled="page <= 1" @click="page--">‹</button>
          <span aria-live="polite">{{ page }} / {{ pdf.numPages }}</span>
          <button aria-label="次のページ" :disabled="page >= pdf.numPages" @click="page++">›</button>
        </div>
      </nav>
      <form v-if="unlock" class="notice" @submit.prevent="submitPassword">
        <label>{{ prompt }} <input v-model="password" type="password" required></label>
        <button class="primary">開く</button>
      </form>
      <p v-else-if="error" class="notice" role="alert">{{ error }}</p>
      <p v-else-if="loading" class="notice" role="status">PDFを読み込み中…</p>
      <PdfPage v-else-if="pdf" :pdf="pdf" :number="page" :rule="rule" :page-roots="pageRoots" :page-raw-inputs="pageRawInputs" :grid-size="gridSize"
        :layout-pipeline="layoutPipeline" :simplify-options="simplifyOptions"
        @update:rule="rule = $event" @update:grid-size="updateGridSize"
        @update:layout-pipeline="updateLayoutPipeline" @update:simplify-options="updateSimplifyOptions"
        @inspected="recordPageRoot" @inspected-batch="recordPageRootsBatch" />
    </template>
  </main>
</template>

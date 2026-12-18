<script setup>
import { computed, nextTick, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { extractPageInput, renderPage } from './renderPage.js'
import { buildLayout, collectGridVariants } from './layout/index.js'
import { evaluateComputed, evaluateStencil, evaluateTransform, evaluateValidations, normalizeTableRows, toCsv } from './stencil.js'
import { absolutePath, ancestorIds, findByPath, findStringAtPoint, indexTree, precedingString } from './treeQuery.js'
import BoxNode from './BoxNode.vue'
import MappingList from './MappingList.vue'
import MappingEditor from './MappingEditor.vue'
import SnapPreview from './SnapPreview.vue'
import LayoutDebugPanel from './LayoutDebugPanel.vue'
import SimplifyDebugPanel from './SimplifyDebugPanel.vue'

const props = defineProps(['pdf', 'number', 'rule', 'pageRoots', 'pageRawInputs', 'gridSize', 'layoutPipeline', 'simplifyOptions'])
const emit = defineEmits(['update:rule', 'update:grid-size', 'update:layout-pipeline', 'update:simplify-options', 'inspected', 'inspected-batch'])
const stage = ref(null)
const boxPanel = ref(null)
const mappingList = ref(null)
const mappingEditor = ref(null)
const width = ref(0)
const status = ref('')
const root = shallowRef(null)
const sheet = shallowRef(null)
const rawInput = shallowRef(null)
const showTree = ref(true)
const showMapping = ref(false)
const viewMode = ref('pdf')
const gridSteps = [0, 1, 2, 3, 5]
const gridStepIndex = computed(() => {
  const idx = gridSteps.indexOf(props.gridSize ?? 0)
  return idx >= 0 ? idx : 0
})
const gridVariants = computed(() => {
  const input = rawInput.value
  if (!input) return []
  return collectGridVariants(input.strings, input.graphics, input.viewport, input.pageNumber, {
    gridSteps,
    pipeline: props.layoutPipeline,
    snapOptions: props.simplifyOptions,
  })
})
function formatVariantSize(gridSize) {
  return gridSize ? `${gridSize}pt` : '0pt'
}
function gridVariantTitle(v) {
  const sizes = v.gridSizes.map(g => (g ? `${g}pt` : 'OFF')).join(', ')
  return [
    `最小グリッド: ${v.gridSize ? `${v.gridSize}pt` : 'OFF'} (同構成: ${sizes})`,
    `Table: ${v.tables.length ? v.tables.join(', ') : 'なし'}`,
    `Repeat: ${v.repeats.length ? v.repeats.map(n => `${n}件`).join(', ') : 'なし'}`,
    `HBox: ${v.totalHbox} (表内 ${v.tableInnerHbox}) / 表内段落: ${v.tableInnerText} / 枠線: ${v.frames}`,
  ].join('\n')
}
const showGuides = ref(true)
const tofuText = ref(true)
const snapStats = ref({ movedBoxes: 0, maxDelta: 0, fontSizes: [] })
const activePointer = ref(null)
const picking = ref(false)
const analyzingAll = ref(false)
const analyzeProgress = ref({ done: 0, total: 0 })
const jsonCopied = ref(false)
const csvCopied = ref(false)
const transformFormat = ref('table')
const computedData = shallowRef(null)
const computedError = ref('')
const transformResult = shallowRef(null)
const transformError = ref('')
const validationResults = shallowRef([])
let allPagesController = null
let computedGen = 0
let transformGen = 0
let validationGen = 0

const isDataView = computed(() => viewMode.value === 'json' || viewMode.value === 'transform')
const selected = shallowRef(null)
const overlay = ref(null)
const guideBounds = shallowRef(null)
const treeIndex = computed(() => indexTree(root.value))
const nodeCount = computed(() => treeIndex.value?.meta?.size ?? 0)
const selectedPath = computed(() => absolutePath(treeIndex.value, selected.value, props.number))
const selectedAncestors = computed(() => ancestorIds(treeIndex.value, selected.value))
const precedingText = computed(() => precedingString(treeIndex.value, selected.value)?.label ?? '')
const frame = computed(() => {
  const b = selected.value, page = root.value
  if (!b || !page) return null
  return { left: 100*b.left/page.right+'%', top: 100*b.top/page.bottom+'%',
    width: 100*(b.right-b.left)/page.right+'%', height: 100*(b.bottom-b.top)/page.bottom+'%' }
})
let observer
let guideFrame = 0
let resizeTimer = 0

function handleKeyDown(event) {
  if (event.key === 'Escape' && picking.value) picking.value = false
}

onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    const w = Math.floor(entry.contentRect.width)
    if (w <= 0) return
    if (width.value === 0) {
      width.value = w
      return
    }
    if (Math.abs(w - width.value) <= 2) return
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      resizeTimer = 0
      if (Math.abs(w - width.value) > 2) width.value = w
    }, 120)
  })
  observer.observe(stage.value)
  window.addEventListener('scroll', scheduleGuides, { capture: true, passive: true })
  window.addEventListener('resize', scheduleGuides)
  window.addEventListener('keydown', handleKeyDown)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  clearTimeout(resizeTimer)
  window.removeEventListener('scroll', scheduleGuides, true)
  window.removeEventListener('resize', scheduleGuides)
  window.removeEventListener('keydown', handleKeyDown)
  cancelAnimationFrame(guideFrame)
  allPagesController?.abort()
})

watch([frame, overlay], updateGuides, { flush: 'post' })
watch([viewMode, sheet], ([mode, el]) => {
  if (!el) return
  el.classList.toggle('dim-pdf', mode === 'simplified')
})

function updateGuides() {
  guideBounds.value = overlay.value?.getBoundingClientRect() ?? null
}

function scheduleGuides() {
  if (guideFrame) return
  guideFrame = requestAnimationFrame(() => {
    guideFrame = 0
    updateGuides()
  })
}

function rebuildLayout() {
  const input = rawInput.value
  if (!input) return
  const prevId = selected.value?.id
  const built = buildLayout(input.strings, input.graphics, input.viewport, input.pageNumber, {
    gridSize: props.gridSize ?? 0,
    pipeline: props.layoutPipeline,
    snapOptions: props.simplifyOptions,
  })
  root.value = built
  emit('inspected', input.pageNumber, built, input)
  selected.value = prevId ? (findNode(built, prevId) ?? null) : null
}

const evaluationOutcome = computed(() => {
  if (!props.pdf || !props.rule?.root) return { data: null, error: null }
  try {
    return { data: evaluateStencil(props.rule, props.pageRoots, props.pdf.numPages), error: null }
  } catch (e) {
    return { data: null, error: e }
  }
})

const evaluatedData = computed(() => evaluationOutcome.value.data)

watch(
  [evaluatedData, () => props.rule?.computed],
  async ([data, computedRule]) => {
    const gen = ++computedGen
    computedError.value = ''
    if (data == null || !computedRule) {
      computedData.value = data
      return
    }
    try {
      const res = await evaluateComputed(data, computedRule)
      if (gen === computedGen) computedData.value = res
    } catch (e) {
      if (gen === computedGen) {
        computedError.value = e?.message ?? String(e)
        computedData.value = data
      }
    }
  },
  { immediate: true }
)

const jsonResultText = computed(() => {
  if (viewMode.value !== 'json' || !props.pdf || !props.rule?.root) return ''
  if (evaluationOutcome.value.error) {
    const e = evaluationOutcome.value.error
    return '// 評価エラー: ' + (e?.message ?? e)
  }
  if (computedError.value) {
    return '// 計算エラー: ' + computedError.value
  }
  return JSON.stringify(computedData.value, null, 2) ?? 'null'
})

const transformedTable = computed(() => normalizeTableRows(transformResult.value))
const transformedCsv = computed(() => toCsv(transformResult.value))
const transformedJson = computed(() => {
  try {
    return JSON.stringify(transformResult.value, null, 2) ?? 'null'
  } catch {
    return 'null'
  }
})

const transformText = computed(() => (
  Array.isArray(props.rule?.transform)
    ? props.rule.transform.join('\n')
    : (props.rule?.transform ?? '')
))

function updateTransformExpr(nextExpr) {
  const value = nextExpr.includes('\n') ? nextExpr.split('\n') : nextExpr
  emit('update:rule', { ...props.rule, transform: value })
}

watch(
  [() => viewMode.value === 'json', computedData, () => props.rule?.validations],
  async ([active, data, validations]) => {
    if (!active || !validations) {
      validationResults.value = []
      return
    }
    const gen = ++validationGen
    const res = await evaluateValidations(data, validations)
    if (gen === validationGen) validationResults.value = res
  },
  { immediate: true }
)

watch(
  [() => viewMode.value === 'transform', computedData, () => props.rule?.transform],
  async ([active, data, expr]) => {
    if (!active) return
    const gen = ++transformGen
    transformError.value = ''
    try {
      const out = await evaluateTransform(data, expr ?? '')
      if (gen === transformGen) transformResult.value = out
    } catch (e) {
      if (gen === transformGen) {
        transformError.value = e?.message ?? String(e)
        transformResult.value = null
      }
    }
  },
  { immediate: true }
)

async function copyCsvResult() {
  try {
    await navigator.clipboard.writeText(transformedCsv.value)
    csvCopied.value = true
    setTimeout(() => { csvCopied.value = false }, 1500)
  } catch { /* ignore */ }
}

function downloadCsvResult() {
  const blob = new Blob(['\uFEFF' + transformedCsv.value], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'extracted.csv'
  a.click()
  URL.revokeObjectURL(url)
}

async function ensureAllPagesAnalyzed() {
  const pdf = props.pdf
  if (!pdf) return
  if (analyzingAll.value && allPagesController && !allPagesController.signal.aborted) return
  const total = pdf.numPages
  const missing = []
  for (let p = 1; p <= total; p++) {
    if (!props.pageRawInputs?.has(p)) missing.push(p)
  }
  if (!missing.length) {
    analyzingAll.value = false
    analyzeProgress.value = { done: total, total }
    return
  }
  const controller = new AbortController()
  allPagesController = controller
  analyzingAll.value = true
  analyzeProgress.value = { done: total - missing.length, total }
  const startGrid = props.gridSize ?? 0
  const startPipeline = props.layoutPipeline
  const startSimplify = props.simplifyOptions
  const batch = []
  try {
    for (const p of missing) {
      controller.signal.throwIfAborted()
      if (props.pageRawInputs?.has(p)) {
        analyzeProgress.value = { done: Math.min(total, analyzeProgress.value.done + 1), total }
        continue
      }
      const page = await pdf.getPage(p)
      try {
        controller.signal.throwIfAborted()
        const input = await extractPageInput(page, controller.signal)
        controller.signal.throwIfAborted()
        const built = buildLayout(input.strings, input.graphics, input.viewport, input.pageNumber, {
          gridSize: props.gridSize ?? 0,
          pipeline: props.layoutPipeline,
          snapOptions: props.simplifyOptions,
        })
        batch.push({ pageNumber: p, rootNode: built, rawInputData: input })
        analyzeProgress.value = { done: Math.min(total, analyzeProgress.value.done + 1), total }
      } finally {
        if (p !== props.number) page.cleanup?.()
      }
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    if (batch.length && !controller.signal.aborted) {
      const currentGrid = props.gridSize ?? 0
      if (currentGrid !== startGrid || props.layoutPipeline !== startPipeline || props.simplifyOptions !== startSimplify) {
        for (const item of batch) {
          const input = item.rawInputData
          item.rootNode = buildLayout(input.strings, input.graphics, input.viewport, input.pageNumber, {
            gridSize: currentGrid,
            pipeline: props.layoutPipeline,
            snapOptions: props.simplifyOptions,
          })
        }
      }
      emit('inspected-batch', batch)
    }
  } catch (e) {
    if (!controller.signal.aborted) console.error(e)
  } finally {
    if (allPagesController === controller) {
      allPagesController = null
      analyzingAll.value = false
    }
  }
}

async function copyJsonResult() {
  try {
    await navigator.clipboard.writeText(jsonResultText.value)
    jsonCopied.value = true
    setTimeout(() => { jsonCopied.value = false }, 1500)
  } catch { /* ignore */ }
}

watch(() => props.pdf, () => {
  allPagesController?.abort()
  allPagesController = null
  analyzingAll.value = false
})

watch(isDataView, (active) => {
  if (active) ensureAllPagesAnalyzed()
})

watch([() => props.gridSize, () => props.layoutPipeline, () => props.simplifyOptions], () => {
  const cachedRoot = props.pageRoots?.get(props.number)
  if (cachedRoot) {
    const prevId = selected.value?.id
    root.value = cachedRoot
    selected.value = prevId ? (findNode(cachedRoot, prevId) ?? null) : null
    return
  }
  rebuildLayout()
})

watch(() => [props.pdf, props.number, width.value, isDataView.value], async ([pdf, number, size, isData], old, cleanup) => {
  if (!pdf) return
  if (!isData && !size) return
  const samePageAndSize = pdf === old?.[0] && number === old?.[1] && size === old?.[2]
  if (!isData && samePageAndSize && sheet.value) return
  if (isData && pdf === old?.[0] && number === old?.[1] && rawInput.value) return

  const isResizeOnly = pdf === old?.[0] && number === old?.[1] && !isData && Boolean(root.value && rawInput.value)
  const controller = new AbortController()
  cleanup(() => controller.abort())
  if (pdf !== old?.[0] || number !== old?.[1]) {
    root.value = null
    selected.value = null
    rawInput.value = null
    sheet.value = null
    stage.value?.replaceChildren()
    if (pdf !== old?.[0]) activePointer.value = null
  } else if (!isData) {
    sheet.value = null
    stage.value?.replaceChildren()
  }

  if (isData) {
    const cachedRaw = props.pageRawInputs?.get(number)
    const cachedRoot = props.pageRoots?.get(number)
    if (cachedRaw && cachedRoot) {
      rawInput.value = cachedRaw
      root.value = cachedRoot
      status.value = ''
      return
    }
    if (cachedRaw) {
      rawInput.value = cachedRaw
      rebuildLayout()
      status.value = ''
      return
    }
    try {
      const page = await pdf.getPage(number)
      controller.signal.throwIfAborted()
      const input = await extractPageInput(page, controller.signal)
      if (controller.signal.aborted) return
      rawInput.value = input
      rebuildLayout()
      status.value = ''
    } catch (error) {
      if (!controller.signal.aborted) console.error(error)
    }
    return
  }

  status.value = 'ページを表示中…'
  try {
    const page = await pdf.getPage(number)
    controller.signal.throwIfAborted()
    const result = await renderPage(page, size, controller.signal)
    if (controller.signal.aborted) return
    stage.value.replaceChildren(result.sheet)
    if (!isResizeOnly) {
      const cachedRaw = props.pageRawInputs?.get(number)
      const cachedRoot = props.pageRoots?.get(number)
      if (cachedRaw && cachedRoot) {
        rawInput.value = cachedRaw
        root.value = cachedRoot
      } else {
        rawInput.value = cachedRaw ?? result.rawInput()
        rebuildLayout()
      }
    }
    sheet.value = result.sheet
    status.value = ''
    ensureAllPagesAnalyzed()
  } catch (error) {
    if (!controller.signal.aborted) {
      stage.value.replaceChildren()
      console.error(error)
      status.value = 'このページを表示できませんでした。'
    }
  }
})
function findNode(node, id) {
  if (node.id === id) return node
  for (const child of node.children ?? []) {
    const found = findNode(child, id)
    if (found) return found
  }
}
async function selectBox(node, { scrollTree = false, scrollSheet = true } = {}) {
  selected.value = node
  await nextTick()
  if (scrollSheet) overlay.value?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  if (scrollTree && showTree.value) {
    boxPanel.value?.querySelector('.box-name[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}
function handleTreePanelClick(event) {
  if (event.target?.closest?.('button, .debug-panel')) return
  selected.value = null
}
function handlePagePanelClick(event) {
  if (isDataView.value) return
  if (event.target?.closest?.('.view-toolbar, .debug-panel, .stage')) return
  selected.value = null
}
async function handleTreeSelect(node) {
  await selectBox(node, { scrollTree: false, scrollSheet: true })
  if (picking.value) {
    mappingEditor.value?.bindNodeToActive(node, selectedPath.value, props.number)
    picking.value = false
  }
}
function hitStringFromEvent(event) {
  if (!sheet.value || !root.value) return null
  const rect = sheet.value.getBoundingClientRect()
  if (!rect.width || !rect.height) return null
  if (event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom) return null
  const x = (event.clientX - rect.left) * root.value.right / rect.width
  const y = (event.clientY - rect.top) * root.value.bottom / rect.height
  return findStringAtPoint(treeIndex.value, x, y)
}
async function handleStageClick(event) {
  if (window.getSelection()?.toString()) return
  const hit = hitStringFromEvent(event)
  if (!hit) {
    selected.value = null
    return
  }
  await selectBox(hit, { scrollTree: true, scrollSheet: false })
  if (picking.value) {
    mappingEditor.value?.bindNodeToActive(hit, selectedPath.value, props.number)
    picking.value = false
    return
  }
}
async function addSelectionToMapping() {
  if (!showMapping.value) {
    showMapping.value = true
    await nextTick()
  }
  mappingList.value?.addFromSelection()
}
async function handleStageDblClick(event) {
  if (picking.value) return
  const hit = hitStringFromEvent(event)
  if (!hit) return
  await selectBox(hit, { scrollTree: true, scrollSheet: false })
  await addSelectionToMapping()
}
async function selectPathOnPage(path) {
  if (!root.value || !path) return
  const node = typeof path === 'string' ? findByPath(root.value, path) : path
  if (node) await selectBox(node, { scrollTree: true, scrollSheet: true })
}
</script>
<template>
  <div class="inspector-shell">
    <div class="inspector" :class="{ 'tree-open': showTree, 'mapping-open': showMapping }">
      <aside v-if="showTree" ref="boxPanel" class="box-panel" aria-label="BB構造" @click="handleTreePanelClick">
        <div class="box-panel-tree">
          <div class="box-panel-header">
            <h2>BB構造</h2>
            <label v-if="simplifyOptions" class="tree-gap-toggle" title="貫通空白 BB（空白行・空白列）を表示">
              <input
                type="checkbox"
                :checked="Boolean(simplifyOptions.showGaps)"
                @change="emit('update:simplify-options', { ...simplifyOptions, showGaps: $event.target.checked })"
              > 空白BB
            </label>
            <button class="icon-btn" aria-label="ツリーを閉じる" @click="showTree = false">×</button>
          </div>
          <ul v-if="root" class="box-tree">
            <BoxNode :key="number" :node="root" :selected="selected?.id" :ancestor-ids="selectedAncestors"
              :show-gaps="Boolean(simplifyOptions?.showGaps)" @select="handleTreeSelect" />
          </ul>
          <p v-if="root && !root.children.length">ページの要素は見つかりませんでした。</p>
        </div>
        <LayoutDebugPanel
          v-if="layoutPipeline"
          :model-value="layoutPipeline"
          :grid-size="gridSize ?? 0"
          :node-count="nodeCount"
          @update:model-value="emit('update:layout-pipeline', $event)"
        />
      </aside>
      <MappingList
        v-if="showMapping"
        ref="mappingList"
        :rule="rule"
        :active-pointer="activePointer"
        :selected-node="selected"
        :selected-path="selectedPath"
        :current-page="number"
        :num-pages="pdf.numPages"
        :page-roots="pageRoots"
        :evaluated-result="evaluatedData"
        @update:rule="emit('update:rule', $event)"
        @select-pointer="activePointer = $event"
        @select-path="selectPathOnPage"
        @close="showMapping = false"
      />
      <div class="page-panel" @click="handlePagePanelClick">
        <div class="view-toolbar" role="toolbar" aria-label="表示モード">
          <button class="small-btn tree-toggle-btn" :aria-pressed="showTree" @click="showTree = !showTree">
            {{ showTree ? '▾ ツリー' : '▸ ツリー' }}
          </button>
          <button class="small-btn tree-toggle-btn" :aria-pressed="showMapping" @click="showMapping = !showMapping">
            {{ showMapping ? '▾ ルール' : '▸ ルール' }}
          </button>
          <template v-if="rawInput">
            <div class="view-tabs">
              <button :aria-pressed="viewMode === 'pdf'" @click="viewMode = 'pdf'">PDF</button>
              <button :aria-pressed="viewMode === 'simplified'" @click="viewMode = 'simplified'">概略View</button>
              <button :aria-pressed="viewMode === 'json'" @click="viewMode = 'json'">抽出JSON</button>
              <button :aria-pressed="viewMode === 'transform'" @click="viewMode = 'transform'">変換/CSV</button>
            </div>
            <label class="snap-control">
              <span>グリッド {{ gridSize ? gridSize + 'pt' : 'OFF' }}</span>
              <input :value="gridStepIndex" type="range" min="0" :max="gridSteps.length - 1" step="1"
                @input="emit('update:grid-size', gridSteps[Number($event.target.value)])">
            </label>
            <div v-if="gridVariants.length" class="grid-variants" role="group" aria-label="グリッド別の切り出し候補">
              <button
                v-for="v in gridVariants"
                :key="v.signature"
                type="button"
                class="grid-variant-chip"
                :aria-pressed="v.gridSizes.includes(gridSize ?? 0)"
                :title="gridVariantTitle(v)"
                @click="emit('update:grid-size', v.gridSize)"
              >
                <span class="grid-variant-pt">{{ formatVariantSize(v.gridSize) }}</span>
                <span class="grid-variant-summary">{{ v.summary }}</span>
                <span v-if="v.detailTag" class="grid-variant-detail">{{ v.detailTag }}</span>
              </button>
            </div>
            <template v-if="viewMode === 'simplified'">
              <label class="snap-check">
                <input v-model="showGuides" type="checkbox"> 揃え軸
              </label>
              <label class="snap-check">
                <input v-model="tofuText" type="checkbox"> 豆腐化
              </label>
              <span class="snap-stats">
                <template v-if="snapStats.fontSizes?.length">文字: {{ snapStats.fontSizes.join('/') }}pt · </template>
                移動: {{ snapStats.movedBoxes }}件 ({{ snapStats.maxDelta.toFixed(1) }}pt)
              </span>
            </template>
          </template>
          <span v-if="picking" class="picker-banner">🎯 クリックで要素を選択（Escで解除）</span>
        </div>
        <SimplifyDebugPanel
          v-if="rawInput && viewMode === 'simplified' && simplifyOptions"
          :model-value="simplifyOptions"
          :grid-size="gridSize ?? 0"
          @update:model-value="emit('update:simplify-options', $event)"
        />
        <p v-if="status && !isDataView" class="notice" role="status">{{ status }}</p>
        <section v-if="viewMode === 'json'" class="json-view" aria-label="抽出結果 JSON">
          <div class="json-view-bar">
            <span v-if="analyzingAll">全ページ解析中… ({{ analyzeProgress.done }} / {{ analyzeProgress.total }}p)</span>
            <span v-else>全 {{ pdf.numPages }} ページ対象 (解析済: {{ pageRoots.size }} / {{ pdf.numPages }}p · grid {{ gridSize }}pt)</span>
            <button class="small-btn" @click="copyJsonResult">{{ jsonCopied ? 'コピー済' : 'JSON コピー' }}</button>
          </div>
          <div v-if="validationResults.length" class="validation-bar" aria-label="バリデーション結果">
            <span
              v-for="v in validationResults"
              :key="v.expr"
              class="validation-badge"
              :class="v.ok ? 'is-pass' : 'is-fail'"
              :title="v.error ? `${v.expr}\nエラー: ${v.error}` : v.expr"
            >{{ v.ok ? '✓' : '✕' }} {{ v.label }}</span>
          </div>
          <pre class="json-view-pre">{{ jsonResultText }}</pre>
        </section>
        <section v-else-if="viewMode === 'transform'" class="transform-view" aria-label="JSONata 変換・CSV 出力">
          <div class="transform-editor-bar">
            <label class="transform-label" for="jsonata-input">JSONata 式</label>
            <span v-if="analyzingAll" class="transform-status">全ページ解析中… ({{ analyzeProgress.done }}/{{ analyzeProgress.total }}p)</span>
            <span v-else class="transform-status">{{ transformedTable.rows.length }} 行</span>
            <div class="view-tabs">
              <button :aria-pressed="transformFormat === 'table'" @click="transformFormat = 'table'">表</button>
              <button :aria-pressed="transformFormat === 'csv'" @click="transformFormat = 'csv'">CSV</button>
              <button :aria-pressed="transformFormat === 'json'" @click="transformFormat = 'json'">JSON</button>
            </div>
            <button class="small-btn" :disabled="!transformedCsv" @click="copyCsvResult">{{ csvCopied ? 'コピー済' : 'CSV コピー' }}</button>
            <button class="small-btn" :disabled="!transformedCsv" @click="downloadCsvResult">CSV 保存</button>
          </div>
          <textarea
            id="jsonata-input"
            class="jsonata-textarea"
            :value="transformText"
            rows="4"
            spellcheck="false"
            placeholder="例: pages.items.{ &quot;振込額&quot;: $$.payout, &quot;内容&quot;: event, &quot;売上&quot;: sales }"
            @input="updateTransformExpr($event.target.value)"
          ></textarea>
          <p v-if="transformError" class="transform-error" role="alert">{{ transformError }}</p>
          <div v-else-if="transformFormat === 'table'" class="csv-table-wrap">
            <table v-if="transformedTable.rows.length" class="csv-table">
              <thead v-if="transformedTable.headers?.length">
                <tr>
                  <th v-for="h in transformedTable.headers" :key="h" :title="h">{{ h }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, rIdx) in transformedTable.rows" :key="rIdx">
                  <td v-for="(cell, cIdx) in row" :key="cIdx" :title="typeof cell === 'object' && cell !== null ? JSON.stringify(cell) : String(cell ?? '')">
                    {{ typeof cell === 'object' && cell !== null ? JSON.stringify(cell) : cell }}
                  </td>
                </tr>
              </tbody>
            </table>
            <p v-else class="mapping-empty">表示する行がありません。</p>
          </div>
          <pre v-else-if="transformFormat === 'csv'" class="json-view-pre">{{ transformedCsv }}</pre>
          <pre v-else class="json-view-pre">{{ transformedJson }}</pre>
        </section>
        <div
          v-show="!isDataView"
          ref="stage"
          class="stage"
          :class="{ 'is-picking': picking }"
          @click="handleStageClick"
          @dblclick="handleStageDblClick"
        ></div>
      </div>
    </div>
    <MappingEditor
      ref="mappingEditor"
      :rule="rule"
      :active-pointer="activePointer"
      :selected-node="selected"
      :selected-path="selectedPath"
      :preceding-text="precedingText"
      :current-page="number"
      :num-pages="pdf.numPages"
      :page-roots="pageRoots"
      :tree-index="treeIndex"
      :picking="picking"
      @update:rule="emit('update:rule', $event)"
      @select-pointer="activePointer = $event"
      @select-path="selectPathOnPage"
      @update:picking="picking = $event"
      @clear-selection="activePointer = null; picking = false"
      @add-from-selection="addSelectionToMapping"
    />
  </div>
  <Teleport v-if="sheet && rawInput && viewMode === 'simplified'" :to="sheet">
    <SnapPreview
      :raw-input="rawInput"
      :grid-size="gridSize"
      :show-guides="showGuides"
      :tofu-text="tofuText"
      :simplify-options="simplifyOptions"
      :layout-root="root"
      @stats="snapStats = $event"
    />
  </Teleport>
  <Teleport v-if="sheet && frame && !isDataView" :to="sheet">
    <div ref="overlay" class="bb-frame" :class="{ 'page-frame': selected?.kind === 'page' }"
      aria-hidden="true" :style="frame"></div>
  </Teleport>
  <Teleport v-if="sheet && guideBounds && !isDataView" to="body">
    <div class="bb-guides" aria-hidden="true">
      <span v-for="edge in ['left', 'right']" :key="edge" :data-edge="edge"
        class="bb-guide-vertical" :style="{ left: guideBounds[edge] + 'px' }"></span>
      <span v-for="edge in ['top', 'bottom']" :key="edge" :data-edge="edge"
        class="bb-guide-horizontal" :style="{ top: guideBounds[edge] + 'px' }"></span>
    </div>
  </Teleport>
</template>

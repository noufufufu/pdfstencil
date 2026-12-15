<script setup>
import { computed, ref, watch } from 'vue'
import { ancestorChain, indexTree, selectNodes } from './treeQuery.js'
import {
  cloneStencil,
  getAtPointer,
  inferNodeKind,
  isTableApplyNode,
  pointerKey,
  resolveContextNodes,
  toRelativePathFromContexts,
} from './stencilTree.js'

const props = defineProps([
  'rule',
  'activePointer',
  'selectedNode',
  'selectedPath',
  'precedingText',
  'currentPage',
  'numPages',
  'pageRoots',
  'treeIndex',
  'picking',
])
const emit = defineEmits(['update:rule', 'select-pointer', 'select-path', 'update:picking', 'clear-selection', 'add-from-selection'])

const editingPath = ref(false)
const pathDraft = ref('')

const activeNode = computed(() => {
  if (!props.activePointer?.length) return null
  return getAtPointer(props.rule?.root, props.activePointer) ?? null
})

const activeKind = computed(() => inferNodeKind(activeNode.value))

// プロパティ直下のキー名（リネーム可能かどうか）
const propertyNameInfo = computed(() => {
  const ptr = props.activePointer
  if (!ptr || ptr.length < 2) return null
  if (ptr.at(-2) === 'properties') {
    return { parentPropsPtr: ptr.slice(0, -1), key: ptr.at(-1) }
  }
  return null
})

const isTemplateNode = computed(() => {
  const ptr = props.activePointer
  return Boolean(ptr && ptr.length >= 2 && ptr.at(-2) === 'templates')
})

const hasSelectPath = computed(() =>
  activeKind.value === 'value-of' ||
  activeKind.value === 'apply-as-array' ||
  activeKind.value === 'apply-as-properties'
)

const activeSelectPath = computed(() => {
  const node = activeNode.value
  if (!node || Array.isArray(node)) return ''
  return node.select ?? node['value-of'] ?? node['apply-as-array'] ?? node['apply-as-properties'] ?? ''
})

watch(() => pointerKey(props.activePointer), () => {
  editingPath.value = false
  if (props.picking) emit('update:picking', false)
})

function mutateActive(fn) {
  if (!props.activePointer?.length) return
  const next = cloneStencil(props.rule)
  const target = getAtPointer(next.root, props.activePointer)
  if (!target) return
  fn(target, next)
  emit('update:rule', next)
}

function updateField(field, value) {
  mutateActive(node => {
    if (value === '' || value === false || value === undefined) delete node[field]
    else node[field] = value
  })
}

function renamePropertyKey(newKey) {
  const info = propertyNameInfo.value
  const trimmed = newKey.trim()
  if (!info || !trimmed || trimmed === info.key) return
  const next = cloneStencil(props.rule)
  const parentProps = getAtPointer(next.root, info.parentPropsPtr)
  if (!parentProps || trimmed in parentProps) return
  // キー順序を維持してリネーム
  const rebuilt = {}
  for (const [k, v] of Object.entries(parentProps)) {
    rebuilt[k === info.key ? trimmed : k] = v
  }
  const grandParentPtr = info.parentPropsPtr.slice(0, -1)
  const grandParent = getAtPointer(next.root, grandParentPtr)
  grandParent.properties = rebuilt
  emit('update:rule', next)
  emit('select-pointer', [...info.parentPropsPtr, trimmed])
}

function changeKind(nextKind) {
  mutateActive(node => {
    const prevSelect = node.select ?? node['value-of'] ?? node['apply-as-array'] ?? node['apply-as-properties'] ?? ''
    const prevProps = node.properties
    const prevTplProps = Array.isArray(node.templates) && node.templates[0]?.properties
      ? node.templates[0].properties
      : null
    delete node['value-of']
    delete node['apply-as-array']
    delete node['apply-as-properties']
    node.kind = nextKind

    if (nextKind === 'value-of') {
      node.select = prevSelect || ''
      delete node.properties
      delete node.templates
      delete node.skip
    } else if (nextKind === 'properties') {
      node.properties = prevProps ?? prevTplProps ?? {}
      delete node.select
      delete node.regexp
      delete node.type
      delete node.templates
      delete node.skip
    } else if (nextKind === 'apply-as-array' || nextKind === 'apply-as-properties') {
      node.select = prevSelect || ''
      if (!Array.isArray(node.templates) || !node.templates.length) {
        const useObjectTemplate =
          nextKind === 'apply-as-properties' ||
          Boolean(prevProps && Object.keys(prevProps).length) ||
          isTableApplyNode(node)
        node.templates = [
          useObjectTemplate
            ? { match: '', kind: 'properties', properties: prevProps ?? {} }
            : { match: '', kind: 'value-of', select: '' },
        ]
      }
      delete node.properties
      delete node.regexp
      delete node.type
      if (nextKind === 'apply-as-properties') delete node.skip
    }
  })
}

function updateSkipText(raw) {
  const nums = raw
    .split(',')
    .map(s => Number(s.trim()))
    .filter(n => Number.isInteger(n) && n > 0)
  updateField('skip', nums.length ? nums : undefined)
}

const skipText = computed(() => (activeNode.value?.skip ?? []).join(', '))

// 現在のコンテキストとマッチノード（親候補プルダウン用）
const contextInfo = computed(() => {
  if (!props.activePointer?.length) return null
  return resolveContextNodes(props.rule, props.activePointer, props.pageRoots, props.numPages, props.currentPage)
})

const matchedNode = computed(() => {
  if (!contextInfo.value || !hasSelectPath.value || !activeSelectPath.value) return null
  const { ctx, contextNodes } = contextInfo.value
  for (const base of contextNodes) {
    const nodes = selectNodes(base, activeSelectPath.value, ctx)
    if (nodes.length) return nodes[0]
  }
  return null
})

const ancestorOptions = computed(() => {
  const node = matchedNode.value
  const root = props.pageRoots.get(props.currentPage)
  if (!node || !root) return { sameValue: [], expanded: [] }
  const idx = props.treeIndex ?? indexTree(root)
  if (!idx.meta.has(node)) return { sameValue: [], expanded: [] }
  const chain = ancestorChain(idx, node, props.currentPage)
  if (!chain.length) return { sameValue: [], expanded: [] }
  const baseText = chain[0].text
  const contextNodes = contextInfo.value?.contextNodes ?? []
  const sameValue = []
  const expanded = []
  for (const entry of chain) {
    const rel = toRelativePathFromContexts(entry.path, contextNodes, idx, props.currentPage)
    const shortPath = rel.split('/').slice(-2).join('/')
    const preview = entry.text.length > 22 ? entry.text.slice(0, 22) + '…' : (entry.text || '（空）')
    const option = {
      path: rel,
      label: entry.node.kind === 'table' ? `${shortPath} → Table` : `${shortPath} → "${preview}"`,
    }
    if (entry.text === baseText && entry.node.kind !== 'table' && entry.node.kind !== 'page') {
      sameValue.push(option)
    } else {
      expanded.push(option)
    }
  }
  return { sameValue, expanded }
})

function applySelectPath(newPath) {
  mutateActive(node => {
    delete node['value-of']
    delete node['apply-as-array']
    delete node['apply-as-properties']
    node.select = newPath
  })
  if (contextInfo.value && newPath) {
    const { ctx, contextNodes } = contextInfo.value
    for (const base of contextNodes) {
      const nodes = selectNodes(base, newPath, ctx)
      if (nodes.length) {
        emit('select-path', nodes[0])
        break
      }
    }
  }
}

function bindNodeToActive(node, absPath) {
  if (!node || !activeNode.value || !hasSelectPath.value) return
  const root = props.pageRoots.get(props.currentPage)
  const rel = root
    ? toRelativePathFromContexts(absPath, contextInfo.value?.contextNodes, props.treeIndex ?? indexTree(root))
    : absPath
  applySelectPath(rel)
}

function startEditPath() {
  pathDraft.value = activeSelectPath.value
  editingPath.value = true
}

function commitEditPath() {
  editingPath.value = false
  const trimmed = pathDraft.value.trim()
  if (trimmed !== activeSelectPath.value) {
    applySelectPath(trimmed)
  }
}

function togglePicker() {
  emit('update:picking', !props.picking)
}

defineExpose({ bindNodeToActive })
</script>

<template>
  <footer class="editor-dock" :class="{ 'is-editing': Boolean(activeNode) }" aria-label="StencilEditor">
    <div v-if="!activeNode" class="dock-idle">
      <code class="dock-idle-path" :title="selectedPath">{{ selectedPath || '—' }}</code>
      <span v-if="precedingText" class="dock-idle-prev" :title="precedingText">← {{ precedingText }}</span>
      <button class="small-btn" :disabled="!selectedNode" @click="$emit('add-from-selection')">+ 追加</button>
    </div>

    <div v-else class="dock-body">
      <div class="dock-row dock-path-row">
        <label v-if="isTemplateNode || activeNode.match" class="inline-field match-field">
          <span>match</span>
          <input
            class="match-input"
            :value="activeNode.match ?? ''"
            placeholder="省略可 (例: tr / page / tr[td[4]])"
            @input="updateField('match', $event.target.value)"
          >
        </label>

        <template v-if="hasSelectPath">
          <div class="path-control">
            <span class="field-label">select</span>
            <input
              class="path-input"
              :value="activeSelectPath"
              placeholder="/page#1/... または相対パス"
              @input="applySelectPath($event.target.value)"
            >
            <select
              v-if="ancestorOptions.sameValue.length || ancestorOptions.expanded.length"
              class="path-ancestor-select"
              value=""
              title="親ノードのパスへ切り替え"
              @change="if ($event.target.value) { applySelectPath($event.target.value); $event.target.value = '' }"
            >
              <option value="">親候補…</option>
              <optgroup v-if="ancestorOptions.sameValue.length" label="同値">
                <option v-for="opt in ancestorOptions.sameValue" :key="opt.path" :value="opt.path">
                  {{ opt.label }}
                </option>
              </optgroup>
              <optgroup v-if="ancestorOptions.expanded.length" label="親（拡大）">
                <option v-for="opt in ancestorOptions.expanded" :key="opt.path" :value="opt.path">
                  {{ opt.label }}
                </option>
              </optgroup>
            </select>
            <button
              class="small-btn picker-btn"
              :class="{ active: picking }"
              :aria-pressed="picking"
              title="Viewをクリックして選択"
              @click="togglePicker"
            >{{ picking ? '解除' : '🎯' }}</button>
          </div>
        </template>
        <code v-else-if="!isTemplateNode" class="path-fallback">オブジェクト（properties）</code>
        <button class="icon-btn dock-close" aria-label="閉じる" @click="$emit('clear-selection')">×</button>
      </div>

      <div class="dock-row dock-detail-row">
        <select class="kind-select" :value="activeKind" @change="changeKind($event.target.value)">
          <option value="value-of">value-of (値)</option>
          <option value="properties">properties (Obj)</option>
          <option value="apply-as-array">apply-as-array (→Arr)</option>
          <option value="apply-as-properties">apply-as-properties (→Obj)</option>
        </select>

        <input
          v-if="propertyNameInfo"
          class="prop-name dock-name"
          :value="propertyNameInfo.key"
          placeholder="項目名"
          @change="renamePropertyKey($event.target.value)"
        >

        <template v-if="activeKind === 'value-of'">
          <input
            class="regexp-input"
            :value="activeNode.regexp ?? ''"
            placeholder="regexp (例: ^\\d+$ / 請求:(.*))"
            title="正規表現（マッチしないと notmatch、グループ1があれば抽出）"
            @input="updateField('regexp', $event.target.value)"
          >
          <select
            class="type-select"
            :value="activeNode.type ?? ''"
            title="出力型"
            @change="updateField('type', $event.target.value)"
          >
            <option value="">型: 自動</option>
            <option value="string">文字列</option>
            <option value="number">数値</option>
            <option value="date">日付(ms)</option>
          </select>
        </template>

        <template v-else-if="activeKind === 'apply-as-array'">
          <label class="inline-field">
            <span>skip</span>
            <input
              class="skip-input"
              :value="skipText"
              placeholder="1, 2"
              title="除外する行番号（1始まり、カンマ区切り）"
              @change="updateSkipText($event.target.value)"
            >
          </label>
        </template>

        <label v-if="!isTemplateNode" class="prop-check" title="未一致なら親テンプレートごと不成立にする">
          <input
            type="checkbox"
            :checked="Boolean(activeNode.required)"
            @change="updateField('required', $event.target.checked)"
          >
          必須
        </label>
      </div>
    </div>
  </footer>
</template>

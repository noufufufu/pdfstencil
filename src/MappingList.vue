<script setup>
import { computed, ref } from 'vue'
import { evaluateStencil } from './stencil.js'
import {
  cloneStencil,
  createExprFromPdfNode,
  findTargetPropertiesPointer,
  getAtPointer,
  inferNodeKind,
  isTableApplyNode,
  pointerKey,
  resolveContextNodes,
  toRelativePathFromContexts,
  uniqueKey,
} from './stencilTree.js'
import { indexTree, selectNodes } from './treeQuery.js'
import StencilNode from './StencilNode.vue'

const props = defineProps([
  'rule',
  'activePointer',
  'selectedNode',
  'selectedPath',
  'currentPage',
  'numPages',
  'pageRoots',
  'evaluatedResult',
])
const emit = defineEmits(['update:rule', 'select-pointer', 'select-path', 'close'])

const listRef = ref(null)

const activeKey = computed(() => pointerKey(props.activePointer))

const evaluatedResult = computed(() => {
  if (props.evaluatedResult !== undefined) return props.evaluatedResult
  if (!props.rule?.root) return null
  return evaluateStencil(props.rule, props.pageRoots, props.numPages)
})

const rootPropEntries = computed(() => Object.entries(props.rule?.root?.properties ?? {}))

function commit(next) {
  emit('update:rule', next)
}

function handlePanelClick(event) {
  if (event.target?.closest?.('.list-item, button')) return
  emit('select-pointer', null)
}

function handleSelect(pointer) {
  emit('select-pointer', pointer)
  const target = getAtPointer(props.rule.root, pointer)
  if (!target || Array.isArray(target)) return
  const sel = target.select ?? target['value-of'] ?? target['apply-as-array'] ?? target['apply-as-properties']
  if (!sel) return
  const { ctx, contextNodes } = resolveContextNodes(props.rule, pointer, props.pageRoots, props.numPages, props.currentPage)
  for (const base of contextNodes) {
    const matched = selectNodes(base, sel, ctx)
    if (matched.length) {
      emit('select-path', matched[0])
      break
    }
  }
}

function resolveRelativeSelectPath(targetPropsPointer) {
  const { contextNodes } = resolveContextNodes(props.rule, targetPropsPointer, props.pageRoots, props.numPages, props.currentPage)
  const currentRoot = props.pageRoots.get(props.currentPage)
  if (!currentRoot) return props.selectedPath || ''
  return toRelativePathFromContexts(props.selectedPath, contextNodes, indexTree(currentRoot), props.currentPage)
}

function addChildAt(propsPointer, useSelection = true) {
  const next = cloneStencil(props.rule)
  const parentProps = getAtPointer(next.root, propsPointer)
  if (!parentProps || typeof parentProps !== 'object') return

  const relPath = useSelection ? resolveRelativeSelectPath(propsPointer) : ''
  const { suggestedKey, expr } = createExprFromPdfNode(useSelection ? props.selectedNode : null, relPath)
  const key = uniqueKey(parentProps, suggestedKey)
  parentProps[key] = expr
  commit(next)
  emit('select-pointer', [...propsPointer, key])
}

function addFromSelection() {
  const targetPropsPtr = findTargetPropertiesPointer(props.rule.root, props.activePointer)
  addChildAt(targetPropsPtr, true)
}

function addTemplateAt(applyPointer) {
  const next = cloneStencil(props.rule)
  const applyNode = getAtPointer(next.root, applyPointer)
  if (!applyNode || Array.isArray(applyNode)) return
  if (!Array.isArray(applyNode.templates)) applyNode.templates = applyNode.templates ? [applyNode.templates] : []
  const idx = applyNode.templates.length
  const useObjectTemplate = inferNodeKind(applyNode) === 'apply-as-properties' || isTableApplyNode(applyNode)
  applyNode.templates.push(
    useObjectTemplate
      ? { match: '', kind: 'properties', properties: {} }
      : { match: '', kind: 'value-of', select: '' }
  )
  commit(next)
  emit('select-pointer', [...applyPointer, 'templates', idx])
}

function removeAt(pointer) {
  if (!pointer?.length) return
  const next = cloneStencil(props.rule)
  const parentPtr = pointer.slice(0, -1)
  const lastKey = pointer.at(-1)
  const parent = getAtPointer(next.root, parentPtr)
  if (Array.isArray(parent)) {
    parent.splice(lastKey, 1)
  } else if (parent && typeof parent === 'object') {
    delete parent[lastKey]
  }
  commit(next)
  if (props.activePointer && pointerKey(props.activePointer).startsWith(pointerKey(pointer).slice(0, -1))) {
    emit('select-pointer', null)
  }
}

function focusMatchingProperty() {
  // v2 入れ子ツリーでは選択位置維持を優先（明示クリックで選択）
}

defineExpose({ addFromSelection, focusMatchingProperty })
</script>

<template>
  <aside class="mapping-panel" aria-label="Stencil ルール" @click="handlePanelClick">
    <div class="mapping-header">
      <h2>Stencil ルール <small>(grid {{ rule.gridSize ?? 0 }}pt)</small></h2>
      <div class="mapping-header-actions">
        <button class="primary small-primary" @click="addFromSelection">+ 追加</button>
        <button class="icon-btn" aria-label="Stencil ルールを閉じる" @click="emit('close')">×</button>
      </div>
    </div>

    <div ref="listRef" class="mapping-list">
      <p v-if="!rootPropEntries.length" class="mapping-empty">
        ページ上の要素をクリックして「+ 追加」（またはダブルクリック）で項目を登録します。
      </p>

      <StencilNode
        v-for="[key, node] in rootPropEntries"
        :key="key"
        :label="key"
        :node="node"
        :pointer="['properties', key]"
        :active-key="activeKey"
        :preview-value="evaluatedResult?.[key]"
        @select="handleSelect"
        @remove="removeAt"
        @add-child="addChildAt($event, false)"
        @add-template="addTemplateAt"
      />
    </div>
  </aside>
</template>

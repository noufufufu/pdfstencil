<script setup>
import { computed, ref } from 'vue'
import { inferNodeKind, pointerKey } from './stencilTree.js'

const props = defineProps({
  label: { type: String, required: true },
  node: { type: Object, required: true },
  pointer: { type: Array, required: true },
  activeKey: { type: String, default: '' },
  previewValue: { default: undefined },
  removable: { type: Boolean, default: true },
  isTemplate: { type: Boolean, default: false },
})

const emit = defineEmits(['select', 'remove', 'add-child', 'add-template'])

const kind = computed(() => inferNodeKind(props.node))
const myKey = computed(() => pointerKey(props.pointer))
const isActive = computed(() => props.activeKey === myKey.value)

const badgeLabel = computed(() => {
  switch (kind.value) {
    case 'value-of': return '値'
    case 'properties': return props.isTemplate ? 'Tpl' : 'Obj'
    case 'apply-as-array': return '→Arr'
    case 'apply-as-properties': return '→Obj'
    default: return '?'
  }
})

const badgeKind = computed(() => {
  switch (kind.value) {
    case 'apply-as-array': return 'table'
    case 'apply-as-properties':
    case 'properties': return 'page'
    default: return 'value'
  }
})

function formatPreview(val) {
  if (val === undefined) return ''
  if (val === null) return 'null'
  if (Array.isArray(val)) return `${val.length}件`
  if (typeof val === 'object') return `{ ${Object.keys(val).length}項目 }`
  const s = String(val)
  return s.length > 26 ? s.slice(0, 26) + '…' : s
}

const previewText = computed(() => {
  if (props.previewValue !== undefined) return formatPreview(props.previewValue)
  if (props.node.select) return props.node.select
  if (props.node.match) return `match: ${props.node.match}`
  return ''
})

const tooltipText = computed(() => {
  const parts = []
  if (props.node.match) parts.push(`match: ${props.node.match}`)
  if (props.node.select) parts.push(`select: ${props.node.select}`)
  if (props.node.regexp) parts.push(`regexp: /${props.node.regexp}/`)
  if (props.node.required) parts.push('必須')
  return parts.join('\n')
})

const propEntries = computed(() => {
  if (kind.value !== 'properties') return []
  return Object.entries(props.node.properties ?? {})
})

const templateList = computed(() => {
  if (kind.value !== 'apply-as-array' && kind.value !== 'apply-as-properties') return []
  return Array.isArray(props.node.templates) ? props.node.templates : (props.node.templates ? [props.node.templates] : [])
})

const canHaveChildren = computed(() =>
  kind.value === 'properties' || kind.value === 'apply-as-array' || kind.value === 'apply-as-properties'
)

const hasChildren = computed(() => propEntries.value.length > 0 || templateList.value.length > 0)

const open = ref(true)

function handleAddChild() {
  open.value = true
  if (kind.value === 'properties') {
    emit('add-child', [...props.pointer, 'properties'])
  } else if (kind.value === 'apply-as-array' || kind.value === 'apply-as-properties') {
    emit('add-template', props.pointer)
  }
}

function childPreview(key) {
  if (props.previewValue && typeof props.previewValue === 'object' && !Array.isArray(props.previewValue)) {
    return props.previewValue[key]
  }
  return undefined
}

function templatePreview() {
  if (Array.isArray(props.previewValue)) return props.previewValue[0]
  if (props.previewValue && typeof props.previewValue === 'object') return props.previewValue
  return undefined
}
</script>

<template>
  <div class="list-group">
    <div
      class="list-item"
      :class="{ active: isActive, 'nested-item': pointer.length > 2 }"
      @click.stop="emit('select', pointer)"
    >
      <button
        v-if="hasChildren"
        class="rule-toggle"
        :aria-expanded="open"
        :title="open ? '折りたたむ' : '展開する'"
        @click.stop="open = !open"
      >{{ open ? '▾' : '▸' }}</button>
      <span v-else class="rule-toggle-spacer" aria-hidden="true"></span>
      <span class="kind-badge" :data-kind="badgeKind">{{ badgeLabel }}</span>
      <div class="list-item-body">
        <div class="list-item-title">
          <strong>{{ label }}</strong>
          <span v-if="node.required" class="req-badge" title="必須">必須</span>
          <span v-if="node.regexp" class="re-badge" :title="node.regexp">/re/</span>
        </div>
        <div class="list-item-preview" :title="tooltipText">{{ previewText || '—' }}</div>
      </div>
      <div class="rule-actions">
        <button
          v-if="canHaveChildren"
          class="icon-btn"
          title="ルールを追加"
          aria-label="ルールを追加"
          @click.stop="handleAddChild"
        >+</button>
        <button
          v-if="removable"
          class="icon-btn"
          title="削除"
          aria-label="削除"
          @click.stop="emit('remove', pointer)"
        >-</button>
      </div>
    </div>

    <!-- properties の子プロパティ -->
    <div v-if="open && kind === 'properties' && propEntries.length" class="nested-list">
      <StencilNode
        v-for="[childKey, childNode] in propEntries"
        :key="childKey"
        :label="childKey"
        :node="childNode"
        :pointer="[...pointer, 'properties', childKey]"
        :active-key="activeKey"
        :preview-value="childPreview(childKey)"
        @select="emit('select', $event)"
        @remove="emit('remove', $event)"
        @add-child="emit('add-child', $event)"
        @add-template="emit('add-template', $event)"
      />
    </div>

    <!-- apply-as-array / apply-as-properties の子テンプレート -->
    <div v-else-if="open && (kind === 'apply-as-array' || kind === 'apply-as-properties') && templateList.length" class="nested-list">
      <StencilNode
        v-for="(tpl, idx) in templateList"
        :key="idx"
        :label="tpl.match ? `match: ${tpl.match}` : `template#${idx + 1}`"
        :node="tpl"
        :pointer="[...pointer, 'templates', idx]"
        :active-key="activeKey"
        :preview-value="templatePreview()"
        :is-template="true"
        @select="emit('select', $event)"
        @remove="emit('remove', $event)"
        @add-child="emit('add-child', $event)"
        @add-template="emit('add-template', $event)"
      />
    </div>
  </div>
</template>

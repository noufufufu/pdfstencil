<script setup>
import { computed, ref, watch } from 'vue'

const props = defineProps(['node', 'selected', 'ancestorIds', 'showGaps'])
defineEmits(['select'])
const hiddenKinds = new Set(['clip', 'text-clip'])
const leafKinds = new Set(['path'])
const visibleChildren = computed(() =>
  leafKinds.has(props.node.kind)
    ? []
    : (props.node.children ?? []).filter(c => !hiddenKinds.has(c.kind) && (props.showGaps || c.kind !== 'gap'))
)
const isAncestor = () => Boolean(props.ancestorIds?.has(props.node.id))
const open = ref(true)
const limit = ref(100)
function revealChild() {
  if (!isAncestor()) return
  open.value = true
  const children = visibleChildren.value
  const idx = children.findIndex(c => c.id === props.selected || props.ancestorIds.has(c.id))
  if (idx >= limit.value) limit.value = Math.ceil((idx + 1) / 100) * 100
}
revealChild()
watch(() => props.selected, revealChild)
const paintDescriptions = { none: 'なし', pattern: 'パターン', transparent: '透明' }
const valueTypeLabels = { date: '日付', number: '数値', string: '文字列' }
const paintEntries = computed(() => {
  const { kind, fillColor, strokeColor } = props.node
  if (kind !== 'rect' && fillColor === undefined && strokeColor === undefined) return []
  return [['塗り', fillColor], ['枠線', strokeColor]].map(([label, color]) => {
    const type = color?.startsWith('#') ? 'solid' : color ?? 'none'
    return { label, color, type, description: label + ' ' + (paintDescriptions[type] ?? color) }
  })
})
const paints = computed(() => props.node.kind === 'rect' ? paintEntries.value : [])
const tooltip = computed(() => {
  const { label, left, right, top, bottom, innerBB, edges, border, layout } = props.node
  const innerBounds = innerBB
    ? ['innerBB x [' + innerBB.left.toFixed(3) + ', ' + innerBB.right.toFixed(3) +
      '] y [' + innerBB.top.toFixed(3) + ', ' + innerBB.bottom.toFixed(3) + ']']
    : []
  const meta = []
  if (layout) meta.push('レイアウト: ' + layout)
  if (border) meta.push('枠線: あり')
  const edgeLabels = { top: '上辺', right: '右辺', bottom: '下辺', left: '左辺' }
  const sources = edges ? Object.entries(edges).map(([side, parts]) =>
    edgeLabels[side] + ' ' + parts.map(({ boxId, start, end }) =>
      boxId + ' [' + start.toFixed(3) + ', ' + end.toFixed(3) + ']').join(', ')) : []
  return [
    label,
    'x1: ' + left.toFixed(3),
    'x2: ' + right.toFixed(3),
    'y1: ' + top.toFixed(3),
    'y2: ' + bottom.toFixed(3),
    ...innerBounds,
    ...meta,
    ...sources,
    ...paintEntries.value.map(paint => paint.description),
  ].join('\n')
})
</script>
<template>
  <li>
    <div class="box-entry">
      <button v-if="visibleChildren.length" class="toggle" :aria-expanded="open"
        :aria-label="node.label + (open ? 'を閉じる' : 'を展開')" @click="open = !open">{{ open ? '▾' : '▸' }}</button>
      <span v-else class="toggle box-leaf" aria-hidden="true"></span>
      <button class="box-name" :aria-pressed="selected === node.id" :title="tooltip"
        :data-kind="node.kind" :data-orientation="node.orientation ?? null" @click="$emit('select', node)">
        <span class="box-label">{{ node.label }}</span>
        <small v-if="node.kind === 'string'" :data-value-type="node.valueType ?? 'string'">{{ valueTypeLabels[node.valueType] ?? '文字列' }}</small>
        <span v-if="paints.length" class="box-paints">
          <span v-for="paint in paints" :key="paint.label" class="box-paint" role="img" :aria-label="paint.description">
            <span class="box-paint-label" aria-hidden="true">{{ paint.label }}</span>
            <span class="box-swatch" :data-paint="paint.type"
              :style="paint.type === 'solid' ? { backgroundColor: paint.color } : null" aria-hidden="true"></span>
          </span>
        </span>
      </button>
    </div>
    <ul v-if="open && visibleChildren.length" class="box-branch">
      <BoxNode v-for="child in visibleChildren.slice(0,limit)" :key="child.id"
        :node="child" :selected="selected" :ancestor-ids="ancestorIds" :show-gaps="showGaps" @select="$emit('select',$event)" />
      <li v-if="visibleChildren.length > limit" class="box-entry"><button class="box-name" @click="limit += 100">続きを表示</button></li>
    </ul>
  </li>
</template>

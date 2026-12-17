<script setup>
import { computed, watch } from 'vue'
import { extractSimplifiedBoxes, snapCoordinates } from './layout/snap.js'
import { createDefaultSimplifyOptions } from './layout/pipeline.js'

const props = defineProps({
  rawInput: { type: Object, required: true },
  gridSize: { type: Number, default: 1 },
  showGuides: { type: Boolean, default: true },
  tofuText: { type: Boolean, default: true },
  simplifyOptions: { type: Object, default: () => createDefaultSimplifyOptions() },
  layoutRoot: { type: Object, default: null },
})

const emit = defineEmits(['stats'])

const baseBoxes = computed(() =>
  extractSimplifiedBoxes(props.rawInput.strings, props.rawInput.graphics, props.simplifyOptions)
)

const snapped = computed(() =>
  snapCoordinates(baseBoxes.value, { ...props.simplifyOptions, gridSize: props.gridSize })
)

const visibleBoxes = computed(() => {
  const opts = props.simplifyOptions ?? {}
  return snapped.value.boxes.filter(box => {
    if (box.kind === 'string') return opts.showStrings !== false
    if (box.isBorderLine) return opts.showLines !== false
    if (box.kind === 'frame' || box.kind === 'rect') return opts.showFrames !== false
    return opts.showOthers !== false
  })
})

const visibleGaps = computed(() => {
  if (!props.simplifyOptions?.showGaps || !props.layoutRoot) return []
  const out = []
  function walk(node) {
    if (!node) return
    if (node.kind === 'gap') {
      out.push(node)
      return
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(props.layoutRoot)
  return out
})

watch(snapped, (value) => {
  emit('stats', value.stats)
}, { immediate: true })

const viewBox = computed(() => {
  const { width, height } = props.rawInput.viewport
  return `0 0 ${width} ${height}`
})

function boxStyleClass(box) {
  if (box.isBorderLine) return 'snap-line'
  if (box.kind === 'frame') return 'snap-frame'
  if (box.kind === 'rect') return 'snap-rect'
  if (box.kind === 'image') return 'snap-image'
  if (box.kind === 'string') return 'snap-string'
  return 'snap-other'
}
</script>

<template>
  <svg class="snap-overlay" :viewBox="viewBox" preserveAspectRatio="none" aria-label="座標スナップ簡略View">
    <g v-if="showGuides" class="snap-guides">
      <line
        v-for="(g, i) in snapped.guides.x"
        :key="'x-' + i"
        :x1="g.value"
        y1="0"
        :x2="g.value"
        :y2="rawInput.viewport.height"
        :class="{ anchored: g.anchored }"
      />
      <line
        v-for="(g, i) in snapped.guides.y"
        :key="'y-' + i"
        x1="0"
        :y1="g.value"
        :x2="rawInput.viewport.width"
        :y2="g.value"
        :class="{ anchored: g.anchored }"
      />
    </g>

    <g v-if="visibleGaps.length" class="snap-gaps">
      <rect
        v-for="gap in visibleGaps"
        :key="gap.id"
        :x="gap.left"
        :y="gap.top"
        :width="Math.max(0.5, gap.right - gap.left)"
        :height="Math.max(0.5, gap.bottom - gap.top)"
        :class="gap.orientation === 'vertical' ? 'snap-gap-v' : 'snap-gap-h'"
      >
        <title>{{ gap.label }} ({{ gap.left.toFixed(1) }}, {{ gap.top.toFixed(1) }} {{ (gap.right - gap.left).toFixed(1) }}×{{ (gap.bottom - gap.top).toFixed(1) }}pt)</title>
      </rect>
    </g>

    <g class="snap-boxes">
      <g v-for="box in visibleBoxes" :key="box.id" :class="boxStyleClass(box)">
        <rect
          :x="box.left"
          :y="box.top"
          :width="Math.max(0.5, box.width)"
          :height="Math.max(0.5, box.height)"
        >
          <title>{{ box.kind }}: {{ box.label }} ({{ box.left.toFixed(1) }}, {{ box.top.toFixed(1) }} {{ box.width.toFixed(1) }}×{{ box.height.toFixed(1) }}pt)</title>
        </rect>
        <text
          v-if="!tofuText && box.kind === 'string'"
          :x="box.left + 1"
          :y="box.bottom - Math.max(1, box.height * 0.18)"
          :font-size="Math.max(5, box.height * 0.8)"
        >{{ box.label }}</text>
      </g>
    </g>
  </svg>
</template>

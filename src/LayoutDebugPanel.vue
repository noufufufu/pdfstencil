<script setup>
import { computed, ref } from 'vue'
import {
  LAYOUT_STEPS,
  LAYOUT_STEP_GROUPS,
  createDefaultLayoutPipeline,
} from './layout/pipeline.js'

const props = defineProps({
  modelValue: { type: Object, required: true },
  gridSize: { type: Number, default: 0 },
  nodeCount: { type: Number, default: 0 },
})

const emit = defineEmits(['update:modelValue'])
const isOpen = ref(true)

const enabledCount = computed(() =>
  LAYOUT_STEPS.filter(step => Boolean(props.modelValue?.[step.key])).length
)

const groupedSteps = computed(() =>
  LAYOUT_STEP_GROUPS.map(group => ({
    ...group,
    steps: LAYOUT_STEPS.filter(step => step.group === group.id),
  }))
)

function isInactive(step) {
  if (step.dependsOn && !props.modelValue?.[step.dependsOn]) return true
  if (step.key === 'quantize' && !props.gridSize) return true
  return false
}

function toggleStep(key, checked) {
  emit('update:modelValue', { ...props.modelValue, [key]: checked })
}

function setAll(enabled) {
  const next = {}
  for (const step of LAYOUT_STEPS) next[step.key] = enabled
  emit('update:modelValue', next)
}

function resetDefault() {
  emit('update:modelValue', createDefaultLayoutPipeline())
}

function runUpTo(targetKey) {
  const next = {}
  let reached = false
  for (const step of LAYOUT_STEPS) {
    if (!reached) {
      next[step.key] = step.key === 'whitespace' ? Boolean(props.modelValue?.whitespace) : true
      if (step.key === targetKey) {
        next[step.key] = true
        reached = true
      }
    } else {
      next[step.key] = false
    }
  }
  emit('update:modelValue', next)
}
</script>

<template>
  <section class="debug-panel layout-debug-panel" :class="{ 'is-open': isOpen }" aria-label="レイアウト切分け">
    <button
      type="button"
      class="debug-panel-summary debug-panel-toggle"
      :aria-expanded="isOpen"
      @click="isOpen = !isOpen"
    >
      <span class="debug-panel-title">レイアウト切分け</span>
      <span class="debug-badge">{{ enabledCount }}/{{ LAYOUT_STEPS.length }}</span>
      <span v-if="nodeCount" class="debug-meta" title="現在のツリーの総ノード数">{{ nodeCount }} nodes</span>
    </button>
    <div v-if="isOpen" class="debug-panel-body">
      <div class="debug-quick-actions">
        <button type="button" class="small-btn" @click="setAll(true)">全ON</button>
        <button type="button" class="small-btn" @click="setAll(false)">全OFF</button>
        <button type="button" class="small-btn" @click="resetDefault">初期値</button>
      </div>
      <div v-for="group in groupedSteps" :key="group.id" class="debug-group">
        <div class="debug-group-label">{{ group.label }}</div>
        <div
          v-for="step in group.steps"
          :key="step.key"
          class="debug-step-row"
          :class="{ 'is-inactive': isInactive(step), 'is-off': !modelValue[step.key] }"
          :title="step.description"
        >
          <label class="debug-step-check">
            <input
              type="checkbox"
              :checked="Boolean(modelValue[step.key])"
              @change="toggleStep(step.key, $event.target.checked)"
            >
            <code class="debug-step-code">{{ step.step }}</code>
            <span class="debug-step-name">{{ step.label }}</span>
            <span v-if="step.key === 'quantize' && !gridSize" class="debug-step-hint">grid=0</span>
          </label>
          <button
            type="button"
            class="debug-upto-btn"
            :title="`${step.step} ${step.label} までを実行（以降をOFF）`"
            @click="runUpTo(step.key)"
          >ここまで</button>
        </div>
      </div>
    </div>
  </section>
</template>

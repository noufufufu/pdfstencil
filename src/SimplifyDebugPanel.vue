<script setup>
import { computed } from 'vue'
import {
  SIMPLIFY_STEPS,
  SIMPLIFY_STEP_GROUPS,
  createDefaultSimplifyOptions,
} from './layout/pipeline.js'

const props = defineProps({
  modelValue: { type: Object, required: true },
  gridSize: { type: Number, default: 0 },
})

const emit = defineEmits(['update:modelValue'])

const enabledCount = computed(() =>
  SIMPLIFY_STEPS.filter(step => Boolean(props.modelValue?.[step.key])).length
)

const groupedSteps = computed(() =>
  SIMPLIFY_STEP_GROUPS.map(group => ({
    ...group,
    steps: SIMPLIFY_STEPS.filter(step => step.group === group.id),
  }))
)

function isInactive(step) {
  if (step.dependsOn && !props.modelValue?.[step.dependsOn]) return true
  if (step.group === 'snap' && !props.gridSize) return true
  return false
}

function toggleStep(key, checked) {
  emit('update:modelValue', { ...props.modelValue, [key]: checked })
}

function setAll(enabled) {
  const next = {}
  for (const step of SIMPLIFY_STEPS) next[step.key] = enabled
  emit('update:modelValue', next)
}

function resetDefault() {
  emit('update:modelValue', createDefaultSimplifyOptions())
}
</script>

<template>
  <details class="debug-panel simplify-debug-panel" open>
    <summary class="debug-panel-summary">
      <span class="debug-panel-title">簡略化ルール</span>
      <span class="debug-badge">{{ enabledCount }}/{{ SIMPLIFY_STEPS.length }}</span>
      <span v-if="!gridSize" class="debug-meta">※ グリッド OFF のためスナップ・量子化は未適用</span>
      <span v-else class="debug-meta">grid={{ gridSize }}pt（スナップ設定はレイアウト解析にも連動）</span>
    </summary>
    <div class="simplify-debug-body">
      <div class="debug-quick-actions">
        <button type="button" class="small-btn" @click="setAll(true)">全ON</button>
        <button type="button" class="small-btn" @click="setAll(false)">全OFF</button>
        <button type="button" class="small-btn" @click="resetDefault">初期値</button>
      </div>
      <div class="simplify-groups">
        <div v-for="group in groupedSteps" :key="group.id" class="simplify-group">
          <div class="debug-group-label">{{ group.label }}</div>
          <div class="simplify-chips">
            <label
              v-for="step in group.steps"
              :key="step.key"
              class="simplify-chip"
              :class="{ 'is-inactive': isInactive(step), 'is-off': !modelValue[step.key] }"
              :title="step.description"
            >
              <input
                type="checkbox"
                :checked="Boolean(modelValue[step.key])"
                @change="toggleStep(step.key, $event.target.checked)"
              >
              <span>{{ step.label }}</span>
            </label>
          </div>
        </div>
      </div>
    </div>
  </details>
</template>

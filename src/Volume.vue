<script setup lang="ts">
import { ref, watch } from 'vue'
import { Volume2, VolumeX } from '@lucide/vue'

const props = defineProps<{ audio?: HTMLAudioElement, expanded:boolean }>()
const level = ref(100), muted = ref(false), systemOnly = ref(false)
let lastLevel = 1
const open = ref(false)
const root = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
watch(()=>props.expanded,()=>{open.value=false})
watch(open,(visible,_,cleanup)=>{
  if (!visible) return
  function outside(event:Event) {
    if (!root.value?.contains(event.target as Node)) open.value=false
  }
  document.addEventListener('pointerdown',outside)
  document.addEventListener('focusin',outside)
  cleanup(()=>{
    document.removeEventListener('pointerdown',outside)
    document.removeEventListener('focusin',outside)
  })
})

watch(() => props.audio, (el, _, cleanup) => {
  if (!el) return
  function sync() {
    if (!el) return
    muted.value = el.muted || el.volume === 0
    level.value = el.muted ? 0 : Math.round(el.volume * 100)
    if (el.volume > 0) lastLevel = el.volume
  }
  sync()
  el.addEventListener('volumechange', sync)
  cleanup(() => el.removeEventListener('volumechange', sync))
}, { immediate: true })

function closePanel(event:KeyboardEvent) {
  if (!open.value) return
  event.stopPropagation()
  open.value=false
  trigger.value?.focus()
}

function toggleMute() {
  const el = props.audio
  if (!el) return
  if (!el.volume) el.volume = lastLevel
  el.muted = !muted.value
}

function update(event: Event) {
  const el = props.audio
  if (!el) return
  const target = Number((event.target as HTMLInputElement).value) / 100
  try {
    el.volume = target
    if (Math.abs(el.volume - target) > 0.01) systemOnly.value = true
    else el.muted = false
  } catch {
    systemOnly.value = true
  }
}
</script>

<template>
  <div class="volume" ref="root" @keydown.esc="closePanel">
    <button class="volume-trigger" ref="trigger" aria-label="调节音量" :aria-expanded="open" @click="open=!open">
      <component :is="muted ? VolumeX : Volume2"/>
    </button>
    <div class="volume-panel" :class="{open}">
      <button :aria-label="muted ? '取消静音' : '静音'" :title="muted ? '取消静音' : '静音'" @click="toggleMute">
        <component :is="muted ? VolumeX : Volume2"/>
      </button>
      <small v-if="systemOnly">请使用设备音量键</small>
      <input v-else type="range" aria-label="音量" min="0" max="100" :value="level"
        :title="level + '%'" :aria-valuetext="level + '%'" @input="update">
    </div>
  </div>
</template>

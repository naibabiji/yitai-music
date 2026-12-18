<script setup lang="ts">
import { ref, watchEffect } from 'vue'

const props = defineProps<{
  id?: string
  thumbnail?: boolean
  load: (id: string, signal: AbortSignal, size?: number) => Promise<Blob>
}>()
const image = ref('')
const element = ref<HTMLElement>()
watchEffect(cleanup => {
  const { id, thumbnail, load } = props
  image.value = ''
  if (!id || !element.value) return
  const controller = new AbortController()
  let observer: IntersectionObserver | undefined
  let url = ''
  cleanup(() => {
    observer?.disconnect()
    controller.abort()
    if (url) URL.revokeObjectURL(url)
  })
  async function fetchImage() {
    observer?.disconnect()
    try {
      const blob = await load(id!, controller.signal, thumbnail ? 320 : 600)
      if (!controller.signal.aborted) image.value = url = URL.createObjectURL(blob)
    } catch {
      // Cover failure leaves the local fallback in place.
    }
  }
  if (thumbnail && 'IntersectionObserver' in window) {
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) fetchImage()
    }, { rootMargin: '160px' })
    observer.observe(element.value)
  } else fetchImage()
})
</script>

<template>
  <span ref="element" class="cover" :aria-hidden="$slots.default ? undefined : true">
    <img v-if="image" :key="image" :src="image" alt="" @error="($event.target as HTMLImageElement).hidden = true">
    <slot/>
  </span>
</template>

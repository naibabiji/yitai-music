import { computed, onUnmounted, ref } from 'vue'

// Only report stalled playback. Never replace the source on a network event.
export function useRecovery() {
  const offline = ref(!navigator.onLine)
  const failed = ref(false)
  const buffering = ref(false)
  const stalled = ref(false)
  let timer: number | undefined

  function networkChanged() {
    offline.value = !navigator.onLine
  }
  function waiting() {
    if (timer !== undefined || failed.value) return
    buffering.value = true
    timer = window.setTimeout(() => { stalled.value = true }, 4000)
  }
  function clearWait() {
    window.clearTimeout(timer)
    timer = undefined
    buffering.value = false
    stalled.value = false
  }
  function fail() {
    clearWait()
    failed.value = true
  }
  function reset() {
    clearWait()
    failed.value = false
  }

  window.addEventListener('offline', networkChanged)
  window.addEventListener('online', networkChanged)
  onUnmounted(() => {
    clearWait()
    window.removeEventListener('offline', networkChanged)
    window.removeEventListener('online', networkChanged)
  })

  const status = computed(() => {
    if (offline.value) return failed.value || stalled.value ? '网络已断开，联网后请重试' : '网络已断开，可继续播放已缓冲的内容'
    if (failed.value) return '播放失败，请重试或切换歌曲'
    return stalled.value ? '正在缓冲，请稍候或重试' : ''
  })
  return { failed, buffering, stalled, status, waiting, clearWait, reset, fail }
}

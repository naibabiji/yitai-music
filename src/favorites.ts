import { computed, ref, reactive } from 'vue'
import type { connect, Song } from './api.js'

export function useFavorites(session: () => ReturnType<typeof connect>) {
  const songs = ref<Song[]>([])
  const ids = computed(() => new Set(songs.value.map(song => song.id)))
  const loading = ref(false)
  const ready = ref(false)
  const pending = reactive(new Set<string>())
  const error = ref('')

  async function refresh() {
    if (loading.value || pending.size) return
    loading.value = true
    error.value = ''
    try {
      songs.value = await session().favorites()
      ready.value = true
    } catch {
      error.value = '无法同步喜欢的歌曲，请重试。'
    } finally {
      loading.value = false
    }
  }

  async function toggle(song: Song) {
    if (loading.value || pending.has(song.id)) return
    if (!ready.value) {
      await refresh()
      return
    }
    pending.add(song.id)
    const liked = !ids.value.has(song.id)
    error.value = ''
    try {
      await session().setFavorite(song.id, liked)
      if (liked) songs.value.unshift(song)
      else songs.value = songs.value.filter(item => item.id !== song.id)
    } catch {
      error.value = '收藏操作未确认，请重新同步。'
    } finally {
      pending.delete(song.id)
    }
  }

  return { songs, ids, loading, pending, ready, error, refresh, toggle }
}

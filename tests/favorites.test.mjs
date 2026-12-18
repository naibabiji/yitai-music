import test from 'node:test'
import assert from 'node:assert/strict'
import { useFavorites } from '../.test-build/favorites.js'

const song = { id: 'a', title: 'A' }

test('同一首在等待服务确认时只发送一次，成功后才显示喜欢', async () => {
  let finish, count = 0
  const favorites = useFavorites(() => ({
    favorites: async () => [],
    setFavorite: () => new Promise(resolve => { count++; finish = resolve })
  }))
  await favorites.refresh()
  const first = favorites.toggle(song)
  await favorites.toggle(song)
  assert.equal(count, 1)
  assert.equal(favorites.ids.value.size, 0)
  assert.ok(favorites.pending.has(song.id))
  finish()
  await first
  assert.ok(favorites.ids.value.has(song.id))
  assert.equal(favorites.pending.size, 0)
})

test('取消失败保留原收藏，再次同步读取其他设备的改动', async () => {
  let remote = [song]
  const favorites = useFavorites(() => ({
    favorites: async () => remote.slice(),
    setFavorite: async () => { throw new Error('offline') }
  }))
  await favorites.refresh()
  await favorites.toggle(song)
  assert.ok(favorites.error.value)
  assert.ok(favorites.ids.value.has(song.id))
  remote = []
  await favorites.refresh()
  assert.equal(favorites.error.value, '')
  assert.equal(favorites.ids.value.size, 0)
})

test('首次同步失败时点爱心只重试读取，不修改账号数据', async () => {
  let reads = 0, writes = 0
  const favorites = useFavorites(() => ({
    favorites: async () => {
      if (!reads++) throw new Error('offline')
      return [song]
    },
    setFavorite: async () => { writes++ }
  }))
  await favorites.refresh()
  assert.equal(favorites.ready.value, false)
  await favorites.toggle(song)
  assert.equal(writes, 0)
  assert.ok(favorites.ids.value.has(song.id))
})

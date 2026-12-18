import test from 'node:test'
import assert from 'node:assert/strict'
import { evictions } from '../.test-build/mediaStore.js'

test('降低容量从最久未用的项目开始清理，恰好够用时停止',()=>{
  const recent={used:13,size:10}, older={used:11,size:5}, oldest={used:10,size:7}
  const entries=[recent,oldest,older]
  assert.deepEqual(evictions(entries,22),[])
  assert.deepEqual(evictions(entries,15),[oldest])
  assert.deepEqual(evictions(entries,10),[oldest,older])
  assert.deepEqual(evictions(entries,0),[oldest,older,recent])
})

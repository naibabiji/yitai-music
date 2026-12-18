import test from 'node:test'
import assert from 'node:assert/strict'
import { destination, Shuffle } from '../.test-build/playback.js'

test('顺序播放在首尾停止，不回绕', () => {
  assert.equal(destination('order', 3, 0, 'previous'), -1)
  assert.equal(destination('order', 3, 0, 'ended'), 1)
  assert.equal(destination('order', 3, 2, 'ended'), -1)
  assert.equal(destination('order', 3, 2, 'next'), -1)
})

test('列表循环允许前后回绕，也支持一首歌', () => {
  assert.equal(destination('list', 3, 2, 'ended'), 0)
  assert.equal(destination('list', 3, 0, 'previous'), 2)
  assert.equal(destination('list', 1, 0, 'ended'), 0)
})

test('单曲循环只对自然播放结束生效', () => {
  assert.equal(destination('one', 3, 1, 'ended'), 1)
  assert.equal(destination('one', 3, 1, 'previous'), 0)
  assert.equal(destination('one', 3, 1, 'next'), 2)
})

test('空队列和无效位置不会触发播放', () => {
  for (const mode of ['order', 'list', 'one']) {
    assert.equal(destination(mode, 0, -1, 'ended'), -1)
    assert.equal(destination(mode, 2, 2, 'next'), -1)
  }
})

const songs = ids => Array.from(ids, id => ({ id }))

test('随机播放连续 50 轮，每轮每项一次，跨轮不连播同一首', () => {
  const queue = songs('abcdefghijkl')
  const state = new Shuffle()
  let current = -1
  for (let round = 0; round < 50; round++) {
    const seen = new Set()
    for (const _ of queue) {
      const next = state.next(queue, current)
      assert.notEqual(next, current)
      assert.ok(queue[next])
      seen.add(next)
      current = next
    }
    assert.equal(seen.size, queue.length)
  }
})

test('中途切换随机保留当前项，上一首回看后可前进', () => {
  const queue = songs('abc')
  const state = new Shuffle()
  state.reset(3, 1)
  const next = state.next(queue, 1)
  assert.notEqual(next, 1)
  assert.equal(state.previous(next), 1)
  assert.equal(state.next(queue, 1), next)
  assert.equal(state.next(queue, next), 2 - next)
})

test('随机队列增删同步调整历史和待播位置', () => {
  const queue = songs('ab')
  const state = new Shuffle()
  state.reset(2, 0)
  assert.equal(state.next(queue, 0), 1)
  queue.push({id:'c'})
  state.append(2)
  queue.shift()
  state.remove(0)
  assert.equal(state.canGoBack, false)
  assert.equal(state.next(queue, 0), 1)
  queue.pop()
  state.remove(1)
  assert.equal(state.next(queue, -1, 'c'), 0)
  assert.equal(state.next(queue, 0), 0)
  assert.equal(state.next([], -1), -1)
})

test('同曲重复入队，仍按位置播放且尽量隔开', () => {
  const queue = songs('aabb')
  const state = new Shuffle()
  let current = -1
  for (let i = 0; i < 40; i++) {
    const next = state.next(queue, current)
    assert.notEqual(queue[next].id, queue[current]?.id)
    current = next
  }
})

test('随机插播优先于前进历史，移除插播后还原位置', () => {
  const order = new Shuffle()
  const queue = ['a','b','c'].map(id=>({id}))
  order.reset(3,0)
  const heard = order.next(queue,0)
  assert.equal(order.previous(heard),0)
  queue.splice(1,0,{id:'d'})
  order.insertNext(1)
  assert.equal(order.next(queue,0),1)
  assert.equal(order.next(queue,1),heard+1)
  assert.equal(order.previous(heard+1),1)
  order.remove(1)
  queue.splice(1,1)
  assert.equal(order.next(queue,-1),heard)
  assert.equal(order.next(queue,heard),3-heard)
})

test('预加载随机下一首不前进或改变历史',()=>{
  const queue=['a','b','c'].map(id=>({id}))
  const shuffle=new Shuffle()
  shuffle.reset(3,0)
  const next=shuffle.peek(queue,0)
  assert.notEqual(next,0)
  assert.equal(shuffle.peek(queue,0),next)
  assert.equal(shuffle.canGoBack,false)
  assert.equal(shuffle.next(queue,0),next)
  assert.equal(shuffle.previous(next),0)
  assert.equal(shuffle.next(queue,0),next)
})

test('随机播放预加载不提前进入下一轮，轮末追加的歌曲优先播放',()=>{
  for(const ids of ['a','ab','abc']){
    const queue=songs(ids)
    const shuffle=new Shuffle()
    shuffle.reset(queue.length,0)
    let current=0
    for(let i=1;i<queue.length;i++) current=shuffle.next(queue,current)
    shuffle.peek(queue,current)
    queue.push({id:'new'})
    shuffle.append(queue.length-1)
    assert.equal(shuffle.next(queue,current),queue.length-1)
  }
})

test('只剩重复歌曲时不预占下一首，仍允许插播同曲',()=>{
  const queue=songs('aa')
  const shuffle=new Shuffle()
  shuffle.reset(queue.length,0)
  assert.equal(shuffle.peek(queue,0),-1)
  queue.push({id:'b'})
  shuffle.append(2)
  assert.equal(shuffle.peek(queue,0),2)
  queue.splice(1,0,{id:'a'})
  shuffle.insertNext(1)
  assert.equal(shuffle.next(queue,0),1)
  assert.equal(shuffle.next(queue,1),3)
})

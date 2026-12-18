import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resolveQueue,restorePlayback,playbackRecord} from '../.test-build/profile.js'

test('恢复时重用已知歌曲，保留重复位置，跳过失效曲目',async()=>{
  const calls=[]
  const result=await resolveQueue(['missing','a','b','a','b'],3,[{id:'a'}],async id=>{
    calls.push(id)
    if(id==='missing') throw Error('70')
    return {id}
  })
  assert.deepEqual(calls,['missing','b'])
  assert.equal(result.position,2)
  assert.deepEqual(result.songs.map(song=>song.id),['a','b','a','b'])
})
test('网络异常不作为已删除的歌曲',async()=>{
  await assert.rejects(resolveQueue(['a'],0,[],async()=>{throw Error('offline')}))
})

test('恢复时进度必须与原队列的歌曲和序号一致',async()=>{
  const known=[{id:'x',duration:100},{id:'y',duration:80}]
  const missing=async()=>{throw Error('70')}
  for(const last of [{index:0,id:'y',time:42},{index:4,id:'x'},{index:0.5,id:'x'}]){
    const state=await restorePlayback(['x','y'],last,known,missing)
    assert.equal(state.position,-1)
    assert.equal(state.time,0)
    assert.deepEqual(state.songs,known)
  }
  const deleted=await restorePlayback(['z','x'],{index:0,id:'z',time:42},known,missing)
  assert.equal(deleted.position,-1)
  const repeated=await restorePlayback(['x','z','x'],{index:2,id:'x',time:42},known,missing)
  assert.equal(repeated.position,1)
  assert.equal(repeated.time,42)
  const ended=await restorePlayback(['x'],{index:0,id:'x',time:100},known,missing)
  assert.equal(ended.time,0)
})

test('恢复失败和旧标签离开不覆盖进度，主动换队列和清空仍保存',t=>{
  const data=new Map()
  const previous=globalThis.localStorage
  globalThis.localStorage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)}
  t.after(()=>{if(previous)globalThis.localStorage=previous;else delete globalThis.localStorage})
  const open=()=>playbackRecord('test:',()=>assert.fail('unexpected storage error'))
  const first=open()
  const last={index:0,id:'x',time:42}
  first.replace(['x'],last)
  open().progress({})
  assert.deepEqual(open().last,last)
  const other=open()
  other.restored([{id:'x'}],last)
  other.progress({...last,time:55})
  first.progress({...last,time:1})
  assert.equal(open().last.time,55)
  first.progress({...last,time:62},true)
  other.progress({...last,time:56})
  assert.equal(open().last.time,62)
  other.replace(['y'],{...last,id:'y'})
  first.progress(last,true)
  first.progress(last)
  assert.equal(open().last.id,'y')
  other.replace([],{})
  assert.deepEqual(open().ids,[])
  assert.deepEqual(open().last,{})
})

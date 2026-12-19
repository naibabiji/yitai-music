import test from 'node:test'
import assert from 'node:assert/strict'
import { startBrowse, reuse, invalidateBrowse, validation } from '../.test-build/browseCache.js'
import { api, connect } from '../.test-build/api.js'

test('重复读取合并，失败可重试，清理后迟到的响应不可复用',async()=>{
  startBrowse('one',true)
  let calls=0
  const load=async()=>++calls
  assert.deepEqual(await Promise.all([reuse('a',load),reuse('a',load)]),[1,1])
  await assert.rejects(reuse('b',async()=>{throw Error()}))
  assert.equal(await reuse('b',load),2)
  const old=reuse('c',load)
  const cover=validation('one','cover')
  invalidateBrowse()
  await old
  cover.remember('v')
  assert.equal(validation('one','cover').matches('v'),false)
  assert.equal(await reuse('c',load),4)
  startBrowse('two',true)
  assert.equal(await reuse('c',load),5)
  invalidateBrowse(false)
  assert.equal(await reuse('c',load),6)
  assert.equal(await reuse('c',load),7)
})

test('分页和搜索条件隔离，扫描与收藏后重读，账号和写入前检查始终联网',async t=>{
  startBrowse('demo',true)
  const calls=[]
  t.mock.method(globalThis,'fetch',async path=>{
    calls.push(path)
    return Response.json({'subsonic-response':{status:'ok',playlist:{entry:[],songCount:0}}})
  })
  const client=connect()
  for(let i=0;i<2;i++){
    await client.songs('',0)
    await client.songs('a',0)
    await client.songs('',100)
    await client.albums('',0)
    await client.artists('',0)
    await client.artistAlbums('a')
    await client.tracks('b')
    await client.playlists('')
    await client.playlistTracks('p')
    await client.folderPage(0)
    await client.favorites()
    await api('onlineCatalog',{query:'test'})
    await api('session')
  }
  assert.equal(calls.length,14)
  assert.equal(calls.filter(p=>p==='/api/session').length,2)
  await assert.rejects(client.replaceTracks({id:'p'},[{id:'old'}],[]),/changed/)
  assert.equal(calls.filter(p=>p==='/rest/getPlaylist').length,2)
  await client.favorites()
  await client.setFavorite('a',true)
  await client.favorites()
  assert.equal(calls.filter(p=>p==='/rest/getStarred2').length,3)
  await client.folderPage(0)
  assert.equal(calls.filter(p=>p==='/api/browseFolders').length,1)
  await api('scanStatus')
  await client.folderPage(0)
  assert.equal(calls.filter(p=>p==='/api/browseFolders').length,2)
})

test('清理缓存不改变自动缓存偏好，包括显式传入 undefined',async()=>{
  startBrowse('demo',true)
  let calls=0
  const read=()=>reuse('page',async()=>++calls)
  assert.equal(await read(),1)
  invalidateBrowse(undefined)
  assert.equal(await read(),2)
  assert.equal(await read(),2)
  invalidateBrowse(false)
  invalidateBrowse(undefined)
  assert.equal(await read(),3)
  assert.equal(await read(),4)
})

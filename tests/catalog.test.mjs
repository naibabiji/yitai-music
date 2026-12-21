import assert from 'node:assert/strict'
import test from 'node:test'
import { useCatalog } from '../.test-build/catalog.js'

globalThis.window = {
  scrollY: 0,
  scrollTo(_x, y) { this.scrollY = y }
}

test('同名专辑由各自 ID 打开，碟号和曲序排序，返回后保留位置', async () => {
  const albums = [{ id:'a', name:'Smoke' }, { id:'b', name:'Smoke' }]
  const catalog = useCatalog(() => ({
    albums: async () => albums,
    tracks: async id => {
      assert.equal(id, 'b')
      return [{ discNumber:2,track:1 }, { discNumber:1,track:3 }, { discNumber:1,track:2 }]
    }
  }))
  await catalog.root('album', '')
  window.scrollY = 840
  await catalog.detail({album:albums[1]})
  assert.deepEqual(catalog.page.value.songs.map(s=>s.track), [2,3,1])
  await catalog.back()
  assert.equal(catalog.list.value,'album')
  assert.equal(window.scrollY,840)
})

test('晚到的搜索结果不能覆盖已切换的分类', async () => {
  let finish
  const catalog = useCatalog(() => ({
    songs: () => new Promise(resolve=>{ finish = resolve }),
    artists: async () => [{ id:'a',name:'artist' }]
  }))
  const request = catalog.root('song','one')
  await catalog.root('artist','two')
  finish([{id:'old'}])
  await request
  assert.equal(catalog.page.value.query,'two')
  assert.equal(catalog.page.value.artists.length,1)
})

test('专辑翻页失败保留第一页，重试用原偏移量', async () => {
  const calls = []
  const catalog = useCatalog(() => ({
    albums: async (_,offset) => {
      calls.push(offset)
      if (calls.length === 2) throw new Error('offline')
      return Array.from({length:offset ? 3 : 48},(_,i)=>({id:String(offset+i)}))
    }
  }))
  await catalog.root('album','')
  assert.ok(catalog.page.value.more)
  await catalog.loadMore()
  assert.ok(catalog.error.value)
  assert.equal(catalog.page.value.albums.length,48)
  await catalog.loadMore()
  assert.deepEqual(calls,[0,48,48])
  assert.equal(catalog.page.value.albums.length,51)
  assert.equal(catalog.page.value.more,false)
})

test('歌单按原顺序播放，包括同一首多次出现', async () => {
  const playlist = { id:'p1', name:'Mix' }
  const catalog = useCatalog(() => ({
    playlists: async () => [playlist],
    playlistTracks: async () => [{track:8},{track:3},{track:8}]
  }))
  await catalog.root('playlist','')
  await catalog.detail({playlist})
  assert.deepEqual(catalog.page.value.songs.map(s=>s.track),[8,3,8])
  await catalog.back()
  assert.equal(catalog.list.value,'playlist')
})

test('打开专辑后立即返回可丢弃迟到的错误', async () => {
  const album = {id:'a'}
  let reject
  const catalog = useCatalog(() => ({
    albums: async () => [album],
    tracks: () => new Promise((_,fail)=>{reject=fail})
  }))
  await catalog.root('album','')
  const request = catalog.detail({album})
  await catalog.back()
  reject(new Error('offline'))
  await request
  assert.equal(catalog.error.value,'')
  assert.equal(catalog.loading.value,false)
  assert.equal(catalog.list.value,'album')
})

test('文件夹按路径自然排序，排除相似前缀，可包含子目录和跨目录搜索', async () => {
  const paths=['现场版/1.mp3','现场/10.mp3','现场/2.mp3','现场/下半场/3.mp3','4.mp3']
  const songs=paths.map((path,i)=>({id:String(i),title:'测试',artist:'乐队',path}))
  const catalog=useCatalog(()=>({folderPage:async offset=>offset===0?
    {songs:songs.slice(0,3),more:true}:{songs:songs.slice(3),more:false}}))
  const rows=()=>catalog.page.value.songs.map(s=>s.path)
  await catalog.root('folder','')
  assert.deepEqual(rows(),['4.mp3'])
  catalog.folderAt('现场')
  assert.deepEqual(rows(),['现场/2.mp3','现场/10.mp3'])
  assert.deepEqual(catalog.page.value.folder.children,[['下半场',1]])
  catalog.folderAt('现场',true)
  assert.equal(rows().length,3)
  await catalog.root('folder','下半场')
  assert.deepEqual(rows(),['现场/下半场/3.mp3'])
})

test('离开文件夹会丢弃迟到的分页响应', async()=>{
  let finish
  const catalog=useCatalog(()=>({folderPage:()=>new Promise(resolve=>{finish=resolve}),playlists:async()=>[]}))
  const loading=catalog.root('folder','')
  await catalog.root('playlist','')
  finish({songs:[],more:true})
  await loading
  assert.equal(catalog.list.value,'playlist')
})

test('整理时歌单已被其他设备修改，拒绝覆盖新顺序',async t=>{
  const {connect}=await import('../.test-build/api.js')
  const before=[{id:'a'},{id:'b'}]
  const calls=[]
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(url)
    return Response.json({'subsonic-response':{status:'ok',playlist:{songCount:2,entry:[...before].reverse()}}})
  })
  await assert.rejects(connect().replaceTracks({id:'p'},before,[]),/changed/)
  assert.deepEqual(calls,['/rest/getPlaylist'])
})

test('全部歌曲按完整索引排序，搜索仍使用搜索结果，失败可重试',async()=>{
  const songs=Array.from({length:205},(_,i)=>({id:String(i),album:'A',track:205-i}))
  let attempts=0
  const catalog=useCatalog(()=>({
    songs:async (q,offset)=>songs.slice(offset,offset+100),
    songIndex:async ()=>{
      if(!attempts++)throw Error('offline')
      return songs
    }
  }))
  await catalog.root('song','')
  assert.ok(catalog.error.value)
  assert.equal(catalog.page.value.songs.length,0)
  await catalog.loadMore()
  assert.equal(catalog.page.value.songs.length,205)
  assert.equal(catalog.page.value.songs[0].track,1)
  assert.equal(catalog.page.value.more,false)
  await catalog.root('song','A')
  assert.equal(catalog.page.value.songs[0].track,205)
  assert.equal(catalog.page.value.more,true)
  await catalog.loadMore()
  assert.equal(catalog.page.value.songs.length,200)
  assert.equal(attempts,2)
})

test('全库授权失效提示重新登录，网络错误保留重试', async () => {
  const expired = '曲库访问已失效，请退出后重新登录。'
  for (const reason of [expired, '曲库读取失败，请重试']) {
    const catalog = useCatalog(() => ({
      songs: async () => Array(100).fill({}),
      songIndex: async () => { throw new Error(reason) }
    }))
    await catalog.root('song', '')
    assert.equal(catalog.error.value, reason === expired ? expired : '加载失败，请检查网络后重试。')
  }
})

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export async function permissions(browser,base,password){
  const other=randomUUID()
  const admin=await browser.newPage(), guest=await browser.newPage()
  const button=(page,name)=>page.getByRole('button',{name,exact:true})
  async function login(page,name,pass){
    page.setDefaultTimeout(8000)
    await page.goto(base)
    await page.getByLabel('用户名',{exact:true}).fill(name)
    await page.getByLabel('密码',{exact:true}).fill(pass)
    await button(page,'登录').click()
    await page.locator('.track').first().waitFor()
    return (await (await page.request.post(base+'/api/session',{headers:{'X-Yitai':'1'}})).json()).scope
  }
  const request=(page,scope)=>(path,data={})=>page.request.post(base+path,{
    headers:{'X-Yitai':'1','X-Yitai-Account':scope},...(path.startsWith('/rest/')?{form:data}:{data})})
  const root=request(admin,await login(admin,'rehearsal',password))
  const songs=(await (await root('/api/browseFolders')).json()).songs
  const hidden=songs.find(t=>t.path.startsWith('Demo2/')).id
  const id=songs.find(t=>t.id!==hidden).id
  await button(admin,'设置').click()
  await button(admin,'用户管理').click()
  for(const [key,value] of [['新用户名','demo'],['新密码',other],['确认新密码',other]])
    await admin.getByLabel(key,{exact:true}).fill(value)
  for(const key of ['仅允许指定目录','Demo'])await admin.getByLabel(key,{exact:true}).check()
  for(const key of ['修改密码','添加个人音源'])await admin.getByRole('checkbox',{name:key,exact:true}).uncheck()
  await button(admin,'添加用户').click()
  await button(admin,'配置 demo 的权限').waitFor()
  const scope=await login(guest,'demo',other)
  const call=request(guest,scope)
  assert.equal(await guest.locator('.track').count(),1)
  await guest.locator('.track').click()
  await guest.waitForFunction(()=>document.querySelector('audio').currentTime>0.2)
  const rest=async(method,data)=>{
    const result=(await (await call('/rest/'+method,data)).json())['subsonic-response']
    assert.equal(result?.status,'ok',method)
    return result
  }
  const all=(await rest('search3',{query:''})).searchResult3
  assert.deepEqual(all.song.map(t=>t.id),[id])
  assert.equal(all.album[0].songCount,1)
  assert(all.artist[0].id)
  assert.deepEqual((await rest('getAlbum',{id:all.album[0].id})).album.song.map(t=>t.id),[id])
  assert.equal((await (await call('/api/browseFolders')).json()).songs.length,1)
  const index=await (await call('/api/songIndex')).json()
  assert.deepEqual(index.map(t=>t.id),[id])
  assert(!('path' in index[0]))
  for(const method of ['getSong','getCoverArt','getLyricsBySongId','star','unstar']){
    assert.equal((await call('/rest/'+method,{id:hidden})).status(),403)
  }
  assert.equal((await guest.request.get(base+'/rest/stream?id='+hidden+'&scope='+scope,{headers:{'X-Yitai-Cache':'1'}})).status(),403)
  for(const route of ['permissions','password','addSource','folderPreview','moveFolder','deleteFolder'])assert.equal((await call('/api/'+route)).status(),403)
  assert.equal((await call('/api/sources')).status(),200)
  console.log('子目录播放、同专辑过滤、相似目录名、直接链接、缓存与接口拒绝通过')
  await rest('star',{id})
  assert.equal((await rest('getStarred2')).starred2.song[0].id,id)
  await rest('createPlaylist',{name:'test',songId:id})
  const list=(await rest('getPlaylists')).playlists.playlist[0]
  assert.equal((await rest('getPlaylist',{id:list.id})).playlist.entry[0].id,id)
  assert.equal((await call('/rest/updatePlaylist',{playlistId:list.id,songIdToAdd:hidden})).status(),403)
  await button(admin,'配置 demo 的权限').click()
  await admin.getByLabel('Demo',{exact:true}).uncheck()
  await admin.getByLabel('Demo2',{exact:true}).check()
  for(const key of ['在线音乐','收藏歌曲'])await admin.getByRole('checkbox',{name:key,exact:true}).uncheck()
  await button(admin,'保存权限').click()
  await admin.getByText(/权限已保存/).waitFor()
  assert.equal((await call('/rest/getSong',{id})).status(),401)
  const next=request(guest,await login(guest,'demo',other))
  assert.equal((await next('/rest/getSong',{id})).status(),403)
  assert.equal((await next('/rest/getPlaylist',{id:list.id})).status(),403)
  assert.equal((await next('/api/sources')).status(),403)
  assert.equal((await next('/rest/getStarred2')).status(),403)
  assert.equal((await next('/rest/getSong',{id:hidden})).status(),200)
  assert.equal((await (await root('/api/browseFolders')).json()).songs.length,2)
  console.log('收藏、歌单、旧会话失效、切换目录与管理员隔离通过')
  await guest.close()
  await admin.close()
  return async restoredBase=>{
    const page=await browser.newPage()
    try{
      base=restoredBase
      const restored=request(page,await login(page,'demo',other))
      assert.equal((await restored('/rest/getSong',{id})).status(),403)
      assert.equal((await restored('/rest/getSong',{id:hidden})).status(),200)
      assert.equal((await restored('/api/sources')).status(),403)
    }finally{await page.close()}
  }
}

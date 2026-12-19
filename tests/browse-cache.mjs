// Build first. All requests stay in the simulated origin.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const browser=await chromium.launch({channel:'chrome'})
try {
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}})
  const page=await context.newPage()
  page.setDefaultTimeout(5000)
  const counts={}
  const count=key=>counts[key]=(counts[key]||0)+1
  const album=[1,2,3].map(i=>({id:'al-'+i,name:'Album '+i,artist:'demo',coverArt:'al-'+i,songCount:1}))
  const song=album.map((a,i)=>({id:'s'+i,album:a.name,title:'Track '+i,artist:'demo',duration:120,coverArt:a.coverArt}))
  let empty=true,large=false
  await page.context().route('**/*',async route=>{
    const url=new URL(route.request().url()),path=url.pathname
    if(url.origin!=='https://localhost')return route.abort()
    if(path==='/api/session'){
      count('session')
      return route.fulfill({json:{id:'demo',scope:'demo',online:true,username:'demo',permissions:{favorites:false}}})
    }
    if(path==='/online/')return route.fulfill({path:'dist/online/index.html'})
    if(path==='/api/songIndex'){
      await new Promise(resolve=>setTimeout(resolve,300))
      return route.fulfill({json:Array.from({length:10000},(_,i)=>({...song[0],id:String(i),track:i+1}))})
    }
    if(path==='/api/sources')return route.fulfill({json:[]})
    if(path.startsWith('/rest/')){
      await new Promise(resolve=>setTimeout(resolve,100))
      if(path==='/rest/getCoverArt'){
        const hit=route.request().headers()['x-yitai-version']==='v1'
        count(hit?'validated':'downloaded')
        return route.fulfill({status:hit?204:200,headers:{'X-Yitai-Version':'v1'},
          ...hit?{}:{contentType:'image/png',body:readFileSync('dist/icon-180.png')}})
      }
      count(path)
      return route.fulfill({json:{'subsonic-response':{status:'ok',searchResult3:empty?{}:{song:large?Array(100).fill(song[0]):song},albumList2:{album}}}})
    }
    if(path==='/'||path.startsWith('/assets/')||path.startsWith('/icon')){
      return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
    }
    return route.abort()
  })
  async function visit(name){
    await page.locator('.categories').getByRole('button',{name,exact:true}).click()
    await page.locator(name==='专辑'?'.record img':'.track').nth(2).waitFor()
  }
  await page.goto('https://localhost/')
  const refresh=page.getByRole('button',{name:'刷新曲库'})
  await refresh.waitFor()
  empty=false
  await refresh.click()
  await page.locator('.track').nth(2).waitFor()
  await visit('专辑')
  for(let i=0;i<2;i++){
    await visit('歌曲')
    await visit('专辑')
  }
  assert.deepEqual(counts,{session:1,'/rest/search3':2,'/rest/getAlbumList2':1,downloaded:3})
  await page.clock.setFixedTime(new Date(Date.now()+65000))
  await visit('歌曲')
  await visit('专辑')
  assert.equal(counts['/rest/search3'],3)
  assert.equal(counts['/rest/getAlbumList2'],2)
  assert.equal(counts.validated,undefined)
  await page.clock.setFixedTime(new Date(Date.now()+310000))
  await visit('歌曲')
  await visit('专辑')
  assert.equal(counts.validated,3)
  await page.reload()
  await page.locator('.track').nth(2).waitFor()
  await visit('专辑')
  assert.deepEqual(counts,{session:2,'/rest/search3':5,'/rest/getAlbumList2':4,downloaded:3,validated:6})
  console.log('空库刷新、反复切换、分级过期、刷新登录和封面复核通过')
  const online=await page.context().newPage()
  online.setDefaultTimeout(5000)
  await online.goto('https://localhost/online/')
  const click=(tab,name)=>tab.getByRole('button',{name,exact:true}).click()
  async function settings(tab){
    await tab.bringToFront()
    await click(tab,'设置')
    await click(tab,tab===page?'存储与缓存':'在线缓存')
    await tab.getByLabel('自动缓存').waitFor()
  }
  async function clear(tab){
    await settings(tab)
    await click(tab,'清理缓存')
    await tab.getByText(/已清理本机缓存/).waitFor()
    assert(await tab.getByLabel('自动缓存').isChecked())
    await click(tab,'关闭设置')
  }
  async function repeat(expected){
    await page.bringToFront()
    const before=counts['/rest/search3']
    for(let i=0;i<2;i++){
      await visit('歌曲')
      await visit('专辑')
    }
    assert.equal(counts['/rest/search3']-before,expected)
  }
  await clear(page)
  await repeat(1)
  await clear(online)
  await repeat(1)
  await settings(online)
  await online.getByLabel('自动缓存').uncheck()
  await online.getByLabel('自动缓存').waitFor()
  await repeat(1)
  await settings(page)
  await page.getByLabel('自动缓存').uncheck()
  await click(page,'关闭设置')
  await online.bringToFront()
  await online.getByLabel('自动缓存').check()
  await repeat(2)
  console.log('本页清理、双页清理和独立开关通过')
  large=true
  const pending=page.waitForRequest('**/api/songIndex')
  await page.reload()
  await pending
  assert.equal(await page.locator('.song-pages').count(),0)
  await page.locator('.song-pages').first().getByText('共 10000 首').waitFor()
  await page.getByLabel('跳转页码').first().fill('100')
  await page.locator('.song-pages').first().getByText('跳转').click()
  assert.equal(await page.locator('.track').count(),100)
  assert.equal(await page.locator('.track .number').last().textContent(),'10000')
  console.log('模拟万首索引延迟返回、总数与末页跳转通过')
} finally {
  await browser.close()
}

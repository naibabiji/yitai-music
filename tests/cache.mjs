import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

export async function verifyCache(browser,url,password,dir){
  const page=await browser.newPage({viewport:{width:390,height:740}})
  page.setDefaultTimeout(10000)
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const requests=[],hits=new Set()
  page.on('response',response=>{
    if(response.status()===204) hits.add(new URL(response.url()).pathname)
  })
  page.context().on('response',r=>{
    if(new URL(r.url()).pathname!=='/rest/stream' || !r.request().serviceWorker()) return
    const row=[r.status(),r.headers()['content-range'],r.headers()['content-length'],!!r.headers()['x-yitai-version']]
    console.log('音频网络响应',row)
    requests.push(row)
  })
  await page.goto(url)
  await page.getByLabel('用户名').fill('rehearsal')
  await page.getByLabel('密码').fill(password)
  await click('登录')
  await page.waitForFunction(()=>navigator.serviceWorker.controller!==null)
  const tracks=page.locator('.track')
  const play=async i=>{
    await tracks.nth(i).click()
    await page.waitForFunction(()=>document.querySelector('audio').currentTime>0.2 && !document.querySelector('audio').paused)
  }
  const waitStored=async count=>page.waitForFunction(async n=>{
    const db=await new Promise(resolve=>{const req=indexedDB.open('yitai-media');req.onsuccess=()=>resolve(req.result)})
    const items=await new Promise(resolve=>{const req=db.transaction('media').objectStore('media').getAll();req.onsuccess=()=>resolve(req.result)})
    db.close()
    return items.filter(i=>i.key.startsWith('audio:')).length===n
  },count)
  await play(0)
  await waitStored(1)
  const first=await page.locator('audio').evaluate(el=>el.src)
  async function lyrics(){
    await click('展开播放页')
    await click('歌词')
    await page.getByText('缓存歌词验证',{exact:true}).first().waitFor()
    await click('封面')
    await click('收起播放页')
  }
  await lyrics()
  await page.locator('audio').evaluate(el=>el.currentTime=5)
  await waitStored(2)
  await play(1)
  await page.waitForTimeout(400)
  assert(requests.some(r=>r[1]?.startsWith('bytes 524288-')))
  const read=async (url,range)=>page.evaluate(async ({url,range})=>{
    const res=await fetch(url,{headers:{Range:range}})
    return [res.status,Array.from(new Uint8Array(await res.arrayBuffer()))]
  },{url,range})
  const file=join(dir,'01.mp3')
  const bytes=readFileSync(file)
  assert.deepEqual(await read(first,'bytes=8-35'),[206,[...bytes.subarray(8,36)]])
  assert.equal(requests.at(-1)[0],204)
  await page.reload()
  await page.waitForLoadState("networkidle")
  await play(0)
  assert.equal(requests.at(-1)[0],204)
  await lyrics()
  assert(hits.has('/rest/getLyricsBySongId'))
  assert(hits.has('/rest/getCoverArt'))
  console.log('已重新验证并使用缓存封面和歌词')
  bytes[20]^=1
  writeFileSync(file,bytes)
  assert.deepEqual(await read(first,'bytes=8-35'),[206,[...bytes.subarray(8,36)]])
  assert.equal(requests.at(-1)[0],206)
  const wrong=new URL(first)
  wrong.searchParams.set('scope','stale')
  assert.equal((await read(wrong.href,'bytes=0-9'))[0],401)
  await click('设置')
  await click('存储与缓存')
  await page.getByText(/浏览器存储配额/).waitFor()
  await page.getByLabel('硬盘已用空间').waitFor()
  const scanned=page.waitForResponse(r=>r.url().endsWith('/api/storage'))
  await click('重新检测')
  const disk=await (await scanned).json()
  assert(disk.count>=2 && disk.songs>=bytes.length && disk.free>0)
  if(process.env.STORAGE_PREVIEW)await page.locator('dialog[open]').screenshot({path:process.env.STORAGE_PREVIEW})
  await click('清理封面缓存')
  await page.getByText('已清理本机封面缓存。').waitFor()
  assert(await page.getByRole('button',{name:'清理封面缓存'}).isDisabled())
  assert(await page.getByRole('button',{name:'清理歌词缓存'}).isEnabled())
  assert(await page.getByRole('button',{name:'清理歌曲缓存'}).isEnabled())
  assert.equal(await page.getByLabel('缓存空间上限').inputValue(),'2048')
  await page.getByLabel('缓存空间上限').selectOption('500')
  assert(await page.locator('dialog[open]').evaluate(el=>el.scrollWidth<=el.clientWidth))
  await click('清理缓存')
  await waitStored(0)
  await page.getByLabel('自动缓存').uncheck()
  await click('返回')
  await click('关闭设置')
  await read(first,'bytes=0-')
  await waitStored(0)
  await click('设置')
  await click('存储与缓存')
  await page.getByLabel('自动缓存').check()
  assert.equal(await page.getByLabel('缓存空间上限').inputValue(),'500')
  await click('返回')
  await click('关闭设置')
  await read(first,'bytes=0-127')
  await waitStored(1)
  // Simulate unreadable IndexedDB blobs in the actual playback worker.
  const worker=page.context().serviceWorkers()[0]
  await worker.evaluate(()=>{
    const original=Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer=function(){
      Blob.prototype.arrayBuffer=original
      return Promise.reject(new Error('unreadable prefix'))
    }
  })
  const recovered=await read(first,'bytes=0-')
  assert.equal(recovered[1].length,bytes.length)
  assert.equal(requests.at(-1)[1],'bytes 0-'+(bytes.length-1)+'/'+bytes.length)
  await waitStored(1)
  await worker.evaluate(()=>{
    const original=Blob.prototype.stream
    Blob.prototype.stream=function(){
      Blob.prototype.stream=original
      return new ReadableStream({start(c){c.error(new Error('unreadable media'))}})
    }
  })
  await assert.rejects(read(first,'bytes=8-35'))
  await waitStored(0)
  assert.deepEqual(await read(first,'bytes=8-35'),[206,[...bytes.subarray(8,36)]])
  assert.equal(requests.at(-1)[0],206)
  await read(first,'bytes=0-')
  await waitStored(1)
  console.log('坏前缀回退整曲、完整缓存损坏后清除并重试通过')
  await click('设置')
  await click('存储与缓存')
  await click('管理曲库文件')
  await page.locator('.manager').waitFor()
  await click('返回播放器')
  await click('退出登录')
  await page.locator('.login').waitFor()
  await waitStored(0)
  console.log('硬盘检测、分项清理与曲库管理入口通过')
  console.log('缓存命中、预加载续传、等长覆盖、跨账号拒绝、清理和关闭通过')
  await page.close()
}

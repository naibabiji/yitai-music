// Use a real seekable WAV. Only the timing of the duration getter is simulated.
import {chromium} from 'playwright'
import assert from 'node:assert/strict'

function silence(seconds){
  const bytes=8000*seconds
  const wav=Buffer.alloc(44+bytes,128)
  wav.write('RIFF')
  wav.writeUInt32LE(36+bytes,4)
  wav.write('WAVEfmt ',8)
  for(const [offset,value] of [[16,16],[24,8000],[28,8000],[40,bytes]])wav.writeUInt32LE(value,offset)
  for(const [offset,value] of [[20,1],[22,1],[32,1],[34,8]])wav.writeUInt16LE(value,offset)
  wav.write('data',36)
  return wav
}

const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  const songs=[29,20].map((duration,i)=>({id:String(i),title:'Tone '+i,artist:'Test',album:'Demo',duration,track:i+1}))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!=='https://localhost')return route.abort()
    const path=url.pathname
    if(path==='/api/session')return route.fulfill({json:{id:'test',scope:'demo',username:'test',permissions:{favorites:false}}})
    if(path==='/rest/search3')return route.fulfill({json:{'subsonic-response':{status:'ok',searchResult3:{song:songs}}}})
    if(path==='/rest/stream'){
      const wav=silence(url.searchParams.get('id')==='0'?30:20)
      const start=Number(route.request().headers().range?.match(/bytes=(\d+)/)?.[1]??0)
      return route.fulfill({status:206,contentType:'audio/wav',headers:{'Accept-Ranges':'bytes',
        'Content-Range':'bytes '+start+'-'+(wav.length-1)+'/'+wav.length},body:wav.subarray(start)})
    }
    if(path==='/'||path.startsWith('/assets/')||path.startsWith('/icon'))return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
    return route.abort()
  })
  await page.goto('https://localhost/')
  await page.locator('.track').first().click()
  await page.waitForFunction(()=>document.querySelector('audio').currentTime>0)
  await page.locator('audio').evaluate(el=>{el.pause();el.currentTime=13})
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('yitai:test:progress')||'{}').time===13)
  await page.addInitScript(()=>{
    const proto=HTMLMediaElement.prototype
    const actual=Object.getOwnPropertyDescriptor(proto,'duration').get
    const seekable=Object.getOwnPropertyDescriptor(proto,'seekable').get
    Object.defineProperty(proto,'seekable',{get(){return window.pendingDuration==null?seekable.call(this):{length:0}}})
    window.pendingDuration=0
    Object.defineProperty(proto,'duration',{get(){return window.pendingDuration??actual.call(this)}})
  })
  await page.reload()
  await page.waitForFunction(()=>document.querySelector('audio')?.readyState>=1)
  const slider=page.getByLabel('进度',{exact:true})
  console.log('恢复后',await page.locator('.seek').innerText())
  assert.equal(await slider.getAttribute('max'),'29')
  assert.equal(await slider.inputValue(),'13')
  for(const value of [NaN,Infinity,0]){
    await page.evaluate(v=>{
      window.pendingDuration=v
      document.querySelector('audio').dispatchEvent(new Event('durationchange'))
    },value)
    assert.equal(await slider.getAttribute('max'),'29')
  }
  await page.evaluate(()=>{
    window.pendingDuration=null
    document.querySelector('audio').dispatchEvent(new Event('durationchange'))
  })
  await page.waitForFunction(()=>document.querySelector('audio').currentTime===13)
  assert.equal(await slider.getAttribute('max'),'30')
  assert(await page.locator('audio').evaluate(el=>el.paused))
  await slider.fill('18')
  await page.waitForFunction(()=>document.querySelector('audio').currentTime===18)
  await page.getByRole('button',{name:'下一首',exact:true}).click()
  await page.waitForFunction(()=>document.querySelector('audio').duration===20)
  assert.equal(await slider.getAttribute('max'),'20')
  assert(await page.locator('audio').evaluate(el=>el.currentTime<2))
  console.log('时长晚到、暂停恢复、拖动和切歌通过')
}finally{await browser.close()}

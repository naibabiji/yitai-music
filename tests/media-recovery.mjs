// Run against a production build, isolated from real accounts and media.
import {chromium} from 'playwright'
import {createServer} from 'node:http'
import {readFileSync,existsSync} from 'node:fs'
import assert from 'node:assert/strict'
const root=process.env.TEST_DIST||'dist'
const sample=readFileSync(root+'/netcheck/sample.wav')
const limit=8*1024*1024
const length=Number(process.env.BYTES)||(process.env.LONG?5760044:sample.length)
const data=Buffer.concat([sample,...Array(Math.ceil(length/sample.length)).fill(sample.subarray(44))],length)
let stall=false, cancelled=false
data.writeUInt32LE(data.length-8,4)
data.writeUInt32LE(data.length-44,40)
const rows=[]
const song=['a','b'].map(id=>({id,title:id,duration:240,artist:'demo'}))
const server=createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost')
  const path=url.pathname
  const json=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value))}
  if(path==='/api/session') return json({id:'demo',scope:'demo',username:'demo',permissions:{favorites:false}})
  if(path==='/rest/stream'){
    const h=req.headers
    const id=url.searchParams.get('id')
    if(h['x-yitai-cache']) res.setHeader('X-Yitai-Version','v1')
    if(h['x-yitai-version']==='v1' && Number(h['x-yitai-prefix'])===data.length){
      rows.push([id,204]);res.writeHead(204);return res.end()
    }
    const [,a,b]=h.range?.match(/bytes=(\d+)-(\d*)/)||[]
    const start=Number(a||0),end=Number(b||data.length-1)
    rows.push([id,206,!!h['x-yitai-cache'],start,end])
    res.writeHead(206,{'Content-Type':'audio/wav','Content-Length':end-start+1,'Content-Range':`bytes ${start}-${end}/${data.length}`})
    if(stall && id==='a'){
      res.on('close',()=>{cancelled=true})
      res.write(data.subarray(0,256*1024))
      return
    }
    return res.end(data.subarray(start,end+1))
  }
  if(path.startsWith('/rest/'))return json({'subsonic-response':{status:'ok',searchResult3:{song},song:song[0],albumList2:{album:[]}}})
  const file=root+path+(path.endsWith('/')?'index.html':'')
  if(!existsSync(file)){res.writeHead(404);return res.end()}
  res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'image/png')
  res.end(readFileSync(file))
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const browser=await chromium.launch({channel:'chrome'})
try{
  const context=await browser.newContext({viewport:{width:390,height:844}})
  const page=await context.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror',console.error)
  const origin='http://127.0.0.1:'+server.address().port
  await page.goto(origin)
  const controlled=()=>page.waitForFunction(()=>!!navigator.serviceWorker.controller)
  await controlled()
  const cdp=await page.context().newCDPSession(page)
  await Promise.all([page.waitForEvent('load'),cdp.send('Page.reload',{ignoreCache:true})])
  await page.locator('.track').first().waitFor()
  await page.waitForTimeout(500)
  await controlled()
  const panel=await page.context().newPage()
  panel.setDefaultTimeout(4000)
  await panel.goto(origin+'/netcheck/')
  const check=async (...expected)=>{
    await panel.getByText('刷新缓存状态').click()
    for(const value of expected) await panel.getByText(value,{exact:true}).waitFor()
  }
  await check('已注册','已接管','可读取')
  if(process.env.CANCEL){
    stall=true
    await page.locator('.track').first().click()
    await page.waitForFunction(()=>document.querySelector('audio').currentTime>0.1)
    await check('服务器','未缓存')
    await page.locator('.track').nth(1).click()
    await page.waitForFunction(()=>document.querySelector('audio').currentTime>0.1)
    await page.waitForTimeout(800)
    assert(cancelled,'switching tracks should cancel the stalled request')
    stall=false
    rows.length=0
  }
  for(const [step,i] of [0,1,0].entries()){
    const track=page.locator('.track').nth(i)
    if(step===0) await track.locator('strong').dblclick({delay:80})
    else await track.click()
    await page.waitForFunction(()=>document.querySelector('audio').currentTime>0.1)
    await page.waitForTimeout(650)
    console.log(rows.at(-1),await page.locator('audio').evaluate(a=>a.buffered.end(0)))
    if(length>limit){
      await check('服务器','未缓存')
      await panel.getByText(/^读取中/).waitFor()
      break
    }
    if(i===0 && rows.at(-1)[1]===206) await check('服务器','已完整缓存',data.length.toLocaleString('en-US')+' B')
  }
  if(length<=limit){
    assert.deepEqual(rows.filter(r=>r[0]==='a').map(r=>r[1]),[206,204])
    await check('本机缓存','已完整缓存','0 B')
    // An independent click on the same row must still restart playback.
    const previous=await page.locator('audio').evaluate(a=>a.src)
    await page.locator('.track').first().click()
    await page.waitForFunction(src=>document.querySelector('audio').src!==src,previous)
    await page.waitForFunction(()=>document.querySelector('audio').currentTime>0.1)
    assert.deepEqual(rows.at(-1),['a',204])
    const before=rows.length
    await Promise.all([page.waitForEvent('load'),cdp.send('Page.reload',{ignoreCache:true})])
    await controlled()
    await page.waitForFunction(()=>document.querySelector('audio').readyState>0)
    assert(rows.length>before && rows.slice(before).every(r=>r[1]===204))
    await check('已接管','本机缓存','0 B')
    // Rapid clicks on different rows and keyboard activation remain independent.
    const track=page.locator('.track')
    await track.nth(1).click()
    await page.waitForFunction(()=>new URL(document.querySelector('audio').src).searchParams.get('id')==='b')
    await track.first().click()
    await page.waitForFunction(()=>new URL(document.querySelector('audio').src).searchParams.get('id')==='a')
    const prior=await page.locator('audio').evaluate(a=>a.src)
    await track.first().press('Enter')
    await page.waitForFunction(src=>document.querySelector('audio').src!==src,prior)
  }
  assert(await panel.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await context.close()
  const blocked=await browser.newPage()
  await blocked.addInitScript(()=>{Object.defineProperty(navigator,'serviceWorker',{value:undefined})})
  await blocked.goto(origin)
  await blocked.locator('.track').first().click({timeout:5000})
  await blocked.waitForFunction(()=>document.querySelector('audio').currentTime>0.1,null,{timeout:5000})
  assert.equal(rows.at(-1)[2],false)
}finally{await browser.close();server.closeAllConnections();server.close()}

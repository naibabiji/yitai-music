// Run after npm run build. Serve only local synthetic data and compiled assets.
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
const root=process.env.TEST_DIST || 'dist'
const wav=readFileSync(root+'/netcheck/sample.wav')
const modes=new Map()
const server=createServer((req,res)=>{
  const name=new URL(req.url,'http://localhost').pathname
  const mode=modes.get(req.headers['user-agent'])
  res.setHeader('cf-ray','0123456789abcdef-LAX')
  if(name==='/api/health'){
    res.writeHead(mode==='service'?502:200,{'Content-Type':'application/json'})
    return res.end(mode==='service'?'false':'true')
  }
  if(name==='/netcheck/sample.wav'){
    const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
    const start=Number(range?.[1]||0), end=Number(range?.[2]||wav.length-1)
    const headers={'Content-Type':'audio/wav','Accept-Ranges':'bytes'}
    if(!range || (mode==='proxy' && range[2])){ res.writeHead(200,headers);return res.end(wav) }
    res.writeHead(206,{...headers,'Content-Range':`bytes ${start}-${end}/${wav.length}`,'Content-Length':end-start+1})
    if(mode==='timeout' && start===360000) return res.flushHeaders()
    if(mode==='slow' && end===262143){
      res.write(wav.subarray(0,4096))
      return setTimeout(()=>res.end(wav.subarray(4096,end+1)),11500)
    }
    return res.end(wav.subarray(start,end+1))
  }
  const file=name==='/netcheck/'?name+'index.html':name
  if(!/^\/(netcheck\/index.html|assets\/[\w.-]+|icon[\w.-]*)$/.test(file)){res.writeHead(404);return res.end()}
  res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html':'image/png')
  res.end(readFileSync(root+file))
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const browser=await chromium.launch({channel:'chrome'})
try{
  await Promise.all(['normal','service','timeout','proxy','slow'].map(async mode=>{
    modes.set(mode,mode)
    const page=await browser.newPage({userAgent:mode,viewport:{width:mode==='normal'?1280:360,height:800},permissions:['clipboard-read','clipboard-write']})
    const errors=[]
    page.on('pageerror',e=>errors.push(e))
    await page.goto('http://127.0.0.1:'+server.address().port+'/netcheck/')
    await page.getByText('开始检测',{exact:true}).click()
    await page.locator('article').waitFor({timeout:45000})
    const result=await page.locator('main').innerText()
    assert.match(result,new RegExp({normal:'良好',service:'音乐服务暂时不可用',timeout:'等待 15 秒',proxy:'未按指定位置',slow:'下载跟不上播放'}[mode]))
    assert.match(result,/跳到第 20 秒后播放 3 秒/)
    await page.getByText('复制报告').click()
    await page.getByText('报告已复制').waitFor()
    const report=await page.evaluate(()=>navigator.clipboard.readText())
    assert.match(report,/Cloudflare LAX/)
    assert.doesNotMatch(report,/127\.0|012345|sample.wav|http:/)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
    if(mode==='normal'){
      modes.set(mode,'service')
      await page.getByRole('button',{name:'重新检测'}).click()
      await page.getByText('良好 → 较差').waitFor()
    }
    assert.deepEqual(errors,[])
    console.log(mode,'passed')
  }))
}finally{await browser.close();server.closeAllConnections();server.close()}

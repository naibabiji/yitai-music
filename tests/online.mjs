// Exercise the real app with synthetic data. Only loopback servers are used.
import {readFileSync} from 'node:fs'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { build } from 'vite'
import ts from 'typescript'

function tone(seconds) {
  const n = seconds*8000
  const wav=Buffer.alloc(44+n)
  wav.write('RIFF')
  wav.writeUInt32LE(n+36,4)
  wav.write('WAVEfmt ',8)
  wav.writeUInt32LE(16,16)
  wav.writeUInt16LE(1,20)
  wav.writeUInt16LE(1,22)
  wav.writeUInt32LE(8000,24)
  wav.writeUInt32LE(8000,28)
  wav.writeUInt16LE(1,32)
  wav.writeUInt16LE(8,34)
  wav.write('data',36)
  wav.writeUInt32LE(n,40)
  for(let i=0;i<n;i++)wav[44+i]=128+Math.round(4*Math.sin(i*0.2))
  return wav
}
const {output}=await build({logLevel:'error',build:{write:false}})
const origin='https://player.invalid'
const fixture=`
  let resolved=false
  lx.on('request',async ({source,action,info})=>{
    if(source==='kw' && action==='lyric' && resolved)return {lyric:'[00:00.00]开场测试\\n[00:00.50]窗边有盏灯\\n[00:01.00]晚风吹过巷子\\n[00:01.50]街灯慢慢亮起来\\n[00:02.00]脚步落在石阶上\\n[00:02.50]留下一点回声\\n[00:03.00]跳转测试\\n[00:03.50]下一班列车进站\\n[00:04.00]风又吹动了窗帘\\n[00:04.50]雨点落在屋檐\\n[00:05.00]远处亮起了灯\\n[00:05.50]收尾测试'}
    if(source==='kw' && action==='musicUrl' && info.musicInfo.songmid==='123' && info.musicInfo.albumId==='42' && info.type==='320k'){resolved=true;return 'https://music.invalid/kw.wav'}
    if(source==='wy')return 'https://music.invalid/wy'+info.musicInfo.songmid+info.type+'.wav'
    if (source!=='kg'||action!=='musicUrl'||info.musicInfo.songmid==='bad')throw Error()
    return new Promise((resolve,reject)=>{
      lx.request('http://provider.invalid/resolve/'+info.musicInfo.hash,{headers:{ver:'1'}},
        (err,res)=>err?reject(err):resolve(res.body.url))
    })
  })
  lx.send('inited',{sources:{wy:{actions:['musicUrl'],qualitys:['128k','320k']},kw:{actions:['musicUrl','lyric'],qualitys:['128k','320k']},kg:{actions:['musicUrl'],qualitys:['128k','320k']}}})
`
const song=(id)=>({source:'kg',audioId:id,name:'样例'+id,singer:'歌手',duration:6,
 types:[{type:'128k',hash:id+'low'},{type:'320k',hash:id+'high'}]})
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL || 'chrome'})
try{
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}})
 const page=await context.newPage()
 page.setDefaultTimeout(7000)
 let signedIn=true, logouts=0
 let updateResult='error'
 let failSetting=false, enabled=false, sourcesAvailable=true, lookups=0, admin=false, saves=0, brokenMedia=false
 const kgReads=new Set()
 const requests=[], audio=[], unexpected=[], errors=[]
 let extra=[],badPaths=[],alternate=false,holdMatch=false
 let finishMatch
 const waitingMatch=new Promise(resolve=>{finishMatch=resolve})
 let release
 const delay=new Promise(resolve=>{release=resolve})
 page.on('pageerror',e=>errors.push(e.message))
 await context.route('**/*',async route=>{
   const req=route.request(), url=new URL(req.url()), path=url.pathname
   const json=data=>route.fulfill({json:data})
   const kg=url.origin==='https://fsandroid.tx.kugou.com'
   if(kg){
     assert.equal(url.search,'?a=1%2B2&b=3')
     kgReads.add(req.resourceType())
   }
   if(kg||url.origin==='https://music.invalid'||path==='/rest/stream'){
     if(kg||url.origin==='https://music.invalid') {
       audio.push(path)
       if(brokenMedia||badPaths.includes(path))return route.fulfill({status:200,headers:{'access-control-allow-origin':'*'},contentType:'text/html',body:'unavailable'})
       const headers=await req.allHeaders()
       if(headers.cookie||headers['x-yitai-account']||headers.referer)errors.push('credentials on media')
     }else if(url.searchParams.get('id')!=='private')errors.push('remote song sent to library')
     const data=tone(6)
     const range=req.headers().range?.match(/^bytes=(\d+)-/)
     const headers={'access-control-allow-origin':'*','accept-ranges':'bytes'}
     if(range)headers['content-range']='bytes '+range[1]+'-'+(data.length-1)+'/'+data.length
     return route.fulfill({status:range?206:200,body:data.subarray(Number(range?.[1]||0)),contentType:'audio/wav',headers})
   }
   if(url.origin==='https://lrclib.net'){
     lookups++
     if(url.searchParams.get('track_name')!=='样例1')errors.push('wrong lookup')
     return route.fulfill({headers:{'access-control-allow-origin':'*'},json:[{trackName:'样例1',artistName:'歌手',syncedLyrics:'[00:00]手动查找测试',duration:6}]})
   }
   if(path==='/rest/getLyricsBySongId'){
     if(new URLSearchParams(req.postData()).get('id')!=='private')errors.push('wrong lyric endpoint')
     return json({'subsonic-response':{status:'ok',lyricsList:{structuredLyrics:[{synced:true,line:[{start:0,value:'曲库歌词测试'}]}]}}})
   }
   if(url.origin!==origin){unexpected.push(url.hostname);return route.abort()}
   if(path==='/icon.svg')return route.fulfill({body:readFileSync('public/icon.svg'),contentType:'image/svg+xml'})
   if(path==='/api/logout'){
     assert.equal(req.method(),'POST')
     signedIn=false
     logouts++
     return json(true)
   }
   if(path==='/api/session'&&!signedIn)return route.fulfill({status:401,json:{error:'未登录'}})
   if(path==='/api/updateStatus'){
     if(updateResult==='starting'){updateResult='done';return json({current:'v1.0.1',supported:true,state:'running',message:'正在切换'})}
     if(updateResult==='done')return json({current:'v1.0.2',supported:true,state:'success',message:'更新成功'})
     return json({current:'v1.0.1',supported:true})
   }
   if(path==='/api/startUpdate'){
     assert.ok(admin && req.postDataJSON().version==='v1.0.2')
     updateResult='starting'
     return json(true)
   }
   if(path==='/api/checkUpdate'){
     assert.ok(admin && req.headers()['x-yitai-account']==='scope')
     if(updateResult==='error')return route.fulfill({status:502,json:{error:'无法获取正式版本，请稍后再试'}})
     if(updateResult==='current')return json({current:'v1.0.1',latest:'v1.0.1',available:false})
     return json({current:'v1.0.1',latest:'v1.0.2',available:true,notes:'测试更新说明'})
   }
   if(path==='/api/setOnline'){
     assert.ok(admin && req.method()==='POST' && req.headers()['x-yitai-account']==='scope')
     if(failSetting)return route.fulfill({status:500,json:{error:'保存失败'}})
     enabled=req.postDataJSON().enabled
     return json(enabled)
   }
   if(path==='/api/session')return json({online:enabled,onlineEnabled:admin?enabled:undefined,playerVersion:admin?'v1.0.1':undefined,admin,username:'test',id:'test',scope:'scope'})
   if(path==='/api/saveMusic'){
     const payload=req.postDataJSON()
     if(!admin || req.method()!=='POST'||url.search||req.headers()['x-yitai-account']!=='scope')errors.push('invalid save request')
     assert.match(payload.lyric,/开场测试/)
     delete payload.lyric
     assert.deepEqual(payload,{title:'酷我样本',artist:'test',quality:'320k',address:'https://music.invalid/kw.wav'})
     saves++
     if(saves===2)return route.fulfill({status:409,json:{error:'该歌曲已保存'}})
     return json({lyricPath:'sample.lrc',path:'在线音乐/test - 酷我样本 [320k].mp3',scanStarted:true})
   }
   if(path==='/api/sources')return json(!sourcesAvailable?[]:[{name:'sample.js',id:'saved',shared:true},...extra])
   if(path==='/api/sourceScript'){
     const script=req.postDataJSON()
     if(script.id!=='saved'){
       assert.ok(script.shared&&extra.some(s=>s.id===script.id&&s.shared))
       const body=fixture.replace("||info.musicInfo.songmid==='bad'",'').replace('http://provider.invalid/resolve/', 'http://provider.invalid/resolve/'+script.id)
       return route.fulfill({body,contentType:'text/plain'})
     }
     assert.equal(script.shared,true)
     return route.fulfill({body:fixture,contentType:'text/plain'})
   }
   if(path==='/api/resolveMusic'){
     const {address,headers}=req.postDataJSON()
     if(req.method()!=='POST'||url.search||req.headers()['x-yitai-account']!=='scope'||headers.ver!=='1')errors.push('bad relay')
     const hash=address.match(/^http:\/\/provider\.invalid\/resolve\/(\w+)$/)?.[1]
     if(!hash)errors.push('wrong resolver')
     return json({statusCode:200,headers:{},body:{url:hash==='1high'?'http://fsandroid.tx.kugou.com/1high.wav?a=1%2B2&b=3':'https://music.invalid/'+hash+'.wav'}})
   }
   if(path==='/api/onlineCatalog'){
     if(req.method()!=='POST'||url.search||req.headers()['x-yitai-account']!=='scope')errors.push('bad query')
     const input=req.postDataJSON()
     requests.push(input)
     if(input.query==='旧搜索' && input.source==='kg'){
       await delay
       return json({lists:[],songs:[song('old')],more:false})
     }
     if(input.query==='private-only')errors.push('private query leaked')
     if(input.source==='wy'){
       if(holdMatch)await waitingMatch
       const match={source:'wy',id:'right',name:'样例1',singer:'歌手',duration:8}
       const songs=alternate && input.query==='样例1 歌手' ? [
         {...match,id:'live',name:'样例1 (Live)'},{...match,id:'cover',singer:'另一位'},
         {...match,id:'short',duration:2},match] : []
       return json({lists:[],songs,more:false})
     }
     if(input.source==='kw')return json({lists:[],songs:[{source:'kw',musicRid:'MUSIC_123',albumId:'42',name:'酷我样本',singer:'test',duration:6,types:[{type:'320k'}]}],more:false})
     if(input.query==='故障')return route.fulfill({status:502,json:{error:'目录不可用'}})
     if(input.kind==='lists')return json({lists:[{id:'5',name:'钢琴曲集',count:8}],songs:[],more:false})
     return json({lists:[],songs:input.kind==='detail'?[song('A'),song('B')]:[song(input.page===1?'1':'bad')],more:input.page===1})
   }
   if(path==='/rest/search3'||path==='/rest/getStarred2'){
     if(req.postData()?.includes('secret')) errors.push('shared query')
     return json({'subsonic-response':{status:'ok',starred2:{},searchResult3:{song:[{id:'private',title:'私人歌曲',artist:'test',album:'VPS 专辑',duration:6,path:'never-store.flac'}]}}})
   }
   const f=output.find(f=>f.fileName===(path.endsWith('/')?path.slice(1)+'index.html':path.slice(1)))
   if(f)return route.fulfill({headers:{'Referrer-Policy':'no-referrer'},body:f.code||f.source,contentType:path.endsWith('/')?'text/html':path.endsWith('.css')?'text/css':'application/javascript'})
   if(!['/icon.svg','/manifest.webmanifest','/icon-512.png'].includes(path)) unexpected.push(path)
   return route.fulfill({status:204})
 })
 const button=name=>page.getByRole('button',{name,exact:true})
 const playing=key=>page.waitForFunction(k=>{
   const audio=document.querySelector('audio')
   return audio.currentSrc.includes(k)&&!audio.paused&&audio.currentTime>0
 },key)
 await page.goto(origin)
 await page.getByText('私人歌曲',{exact:true}).first().click()
 await playing('/rest/stream')
 assert.equal(await button('在线音乐').count(),0)
 assert.equal(await page.getByText('在线音源').count(),0)
 assert.ok(!await page.evaluate(()=>performance.getEntriesByType('resource').some(e=>/online|lxWorker|sources/.test(e.name))))
 const toggle=page.getByRole('switch',{name:'在线音乐'})
 await button('设置').click()
 assert.equal(await toggle.count(),0)
 assert.equal(await button('版本更新').count(),0)
 assert.equal(await page.getByRole("link",{name:"网络诊断"}).getAttribute("href"),"/netcheck/")
 await button('关闭设置').click()
 admin=true
 await page.reload()
 await button('设置').click()
 assert.equal(await page.getByRole("link",{name:"网络诊断"}).getAttribute("href"),"/netcheck/")
 await button('版本更新').click()
 await button('检查更新').click()
 await page.getByText('无法获取正式版本，请稍后再试').waitFor()
 updateResult='current'
 await button('检查更新').click()
 await page.getByText('暂无更高版本').waitFor()
 updateResult='new'
 await button('检查更新').click()
 await page.getByText('发现新版本 v1.0.2').waitFor()
 await page.getByText('测试更新说明').waitFor()
 await button('立即更新').click()
 await page.getByText('正在切换').waitFor()
 await button('刷新播放器').waitFor()
 await button('返回').click()
 await toggle.waitFor()
 assert.equal(await toggle.getAttribute('aria-checked'),'false')
 failSetting=true
 await toggle.click()
 await page.getByRole('alert').waitFor()
 assert.equal(await toggle.getAttribute('aria-checked'),'false')
 failSetting=false
 await toggle.click()
 await page.locator('.mode-switch').waitFor({state:'attached'})
 assert.equal(await toggle.getAttribute('aria-checked'),'true')
 await page.reload()
 await button('设置').click()
 await toggle.click()
 await page.locator('.mode-switch').waitFor({state:'detached'})
 assert.equal(await toggle.getAttribute('aria-checked'),'false')
 admin=false
 enabled=true
 await page.reload()
 await page.getByText('私人歌曲',{exact:true}).first().click()
 await playing('/rest/stream')
 await page.locator('audio').evaluate(el=>{el.currentTime=2})
 await page.waitForFunction(()=>JSON.parse(localStorage.getItem('yitai:test:progress'))?.time>=2)
 const capture=async name=>{
   for(const width of [320,390,1152,390]){
     await page.setViewportSize({width,height:844})
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
     if(name==='private'||name==='online'){
       const exit=page.locator('header').getByRole('button',{name:'退出登录'})
       await exit.waitFor()
       assert.ok(await exit.evaluate(el=>Math.abs(el.getBoundingClientRect().top-document.querySelector('.mode-switch').getBoundingClientRect().top)<3))
     }
     if(name==='online')assert.ok(await page.locator('nav').evaluate(el=>el.scrollWidth<=el.clientWidth))
     if(process.env.ONLINE_CAPTURE)await page.screenshot({path:process.env.ONLINE_CAPTURE+'/'+name+'-'+width+'.png'})
   }
 }
 await capture('private')
 await button('设置').click()
 await page.getByRole('heading',{name:'我的曲库设置'}).waitFor()
 assert.equal(await page.getByRole('dialog').getByRole('button',{name:'退出登录'}).count(),0)
 assert.equal(await button('音源管理').count(),0)
 await button('关闭设置').click()
 await button('在线音乐').click()
 await page.waitForURL(origin+'/online/')
 await page.getByLabel('在线音质').waitFor()
 await page.waitForFunction(()=>!document.documentElement.dataset.switch)
 await capture('online')
 await button('设置').click()
 await page.getByRole('heading',{name:'在线音乐设置'}).waitFor()
 await page.getByRole('dialog').getByRole('button',{name:'退出登录'}).waitFor()
 assert.equal(await button('曲库管理').count(),0)
 assert.equal(await button('上传歌曲').count(),0)
 await capture('settings')
 await page.getByLabel('起播失败时自动换源').uncheck()
 await page.getByLabel('歌词字号').selectOption({label:'大'})
 assert.equal(await page.locator('main').evaluate(el=>el.style.getPropertyValue('--lyric-scale')),'1.2')
 await button('音源管理').click()
 await page.getByRole('heading',{name:'在线音源'}).waitFor()
 await page.getByText('支持导入洛雪音乐（LX Music）兼容的自定义音源脚本，不保证稳定性。',{exact:true}).waitFor()
 if(process.env.ONLINE_CAPTURE)await capture('sources')
 await button('返回设置').click()
 await button('关闭设置').click()
 await page.getByLabel('在线音质').waitFor()
 const cache=page.getByRole('dialog',{name:'在线缓存'})
 const switchCache=async enabled=>{
   await button('设置').click()
   await button('在线缓存').click()
   const toggle=cache.getByLabel('自动缓存')
   assert.equal(await toggle.isChecked(),!enabled)
   await toggle.setChecked(enabled)
   await cache.locator('fieldset:not([disabled])').waitFor()
   await button('关闭设置').click()
 }
 await switchCache(false)
 if(process.env.ONLINE_CAPTURE)await page.screenshot({path:process.env.ONLINE_CAPTURE+'/home.png'})
 await button('开始搜索').click()
 await page.getByText('请输入歌曲、歌手或歌单名称').waitFor()
 const snapshot=()=>page.evaluate(()=>JSON.stringify(localStorage))
 let before=await snapshot()
 await button('酷狗').click()
 const input=page.getByLabel('搜索在线音乐')
 const card=page.getByLabel('卡片搜索')
 await card.fill('secret')
 assert.equal(await input.inputValue(),'secret')
 await button('开始搜索').click()
 await page.getByText('样例1',{exact:true}).waitFor()
 assert.equal(requests.length,1)
 assert.equal(audio.length,0)
 assert.equal(await page.getByLabel('播放音源').inputValue(),'saved')
 await button('设置').click()
 await page.getByLabel('点播音质').selectOption('320k')
 await button('关闭设置').click()
 assert.equal(await page.getByLabel('在线音质').inputValue(),'320k')
 await button('加载更多').click()
 extra=[{id:'backup',name:'backup.js',shared:true}]
 await page.getByText('样例bad',{exact:true}).click()
 await page.getByText('未能解析播放地址').waitFor()
 assert.equal(await snapshot(),before)
 await button('关闭').click()
 await button('设置').click()
 await page.getByLabel('起播失败时自动换源').check()
 await button('关闭设置').click()
 before=await snapshot()
 const selectFirst=()=>page.locator('.online').getByText('样例1',{exact:true}).click()
 const shared=id=>({id,name:id+'.js',shared:true})
 const prior=requests.length
 extra=[{id:'personal',name:'personal.js'},shared('backup')]
 await page.locator('.online').getByText('样例bad',{exact:true}).click()
 await playing('/backupbadhigh.wav')
 badPaths=['/1high.wav']
 await selectFirst()
 await playing('/backup1high.wav')
 assert.equal(requests.length,prior)
 extra=[]
 alternate=true
 holdMatch=true
 const started=page.waitForRequest(r=>r.url().endsWith('/onlineCatalog') && r.postDataJSON().source==='wy')
 await selectFirst()
 await started
 await button('取消').click()
 finishMatch()
 holdMatch=false
 await page.waitForTimeout(150)
 assert.equal(audio.some(a=>a.includes('wyright')),false)
 await selectFirst()
 await playing('/wyright320k.wav')
 assert.equal(audio.some(a=>/live|cover|short/.test(a)),false)
 await button('播放队列 (2)').click()
 await page.locator('.entry-line.selected').getByText('网易云').waitFor()
 await button('返回搜索').click()
 alternate=false
 await page.getByLabel('在线音质').selectOption({index:0})
 badPaths=['/1low.wav']
 await selectFirst()
 await playing('/1high.wav')
 await page.getByLabel('在线音质').selectOption('320k')
 badPaths=[]
 brokenMedia=true
 extra=['a','b','c','d'].map(shared)
 const startAttempts=audio.length
 await selectFirst()
 await page.getByText(/换源 3 次/).waitFor()
 assert.deepEqual(audio.slice(startAttempts),['/1high.wav','/a1high.wav','/b1high.wav','/c1high.wav'])
 extra=[]
 await selectFirst()
 await page.getByText(/酷狗 · 320k · 无法加载音频/).waitFor()
 assert.equal(await page.locator('audio').evaluate(el=>el.error?.code),4)
 await button('跳过').waitFor()
 await switchCache(true)
 brokenMedia=false
 await button('播放').click()
 await playing('/1high.wav')
 assert.equal(await page.locator('audio').evaluate(el=>el.src),'https://fsandroid.tx.kugou.com/1high.wav?a=1%2B2&b=3')
 assert.ok(kgReads.has('media') && kgReads.has('fetch'))
 assert.equal(await page.locator('.recovery').count(),0)
 await button('暂停').click()
 await button('展开播放页与歌词').click()
 await page.getByText('暂无歌词').waitFor()
 assert.equal(await button('保存到 VPS').count(),0)
 assert.equal(lookups,0)
 await button('在线查找').click()
 await page.locator('.match').first().click()
 await button('手动查找测试').waitFor()
 assert.equal(lookups,1)
 await button('收起播放页').click()
 await button('展开播放页与歌词').click()
 await button('手动查找测试').waitFor()
 await button('收起播放页').click()
 await button('播放').click()
 await page.locator('audio').evaluate(el=>{el.currentTime=2})
 await button('返回私人曲库').click()
 await page.waitForURL(origin+'/')
 await page.waitForFunction(()=>document.querySelector('audio')?.currentTime>=2)
 assert.equal(await page.locator('audio').evaluate(el=>el.paused),true)
 admin=true
 await page.emulateMedia({reducedMotion:'reduce'})
 await button('在线音乐').click()
 await page.waitForURL(origin+'/online/')
 assert.equal(await page.evaluate(()=>document.documentElement.dataset.switch),undefined)
 await page.emulateMedia({reducedMotion:'no-preference'})
 // The private player may round its own seek position on metadata reload.
 // Check the restored position, then require byte-for-byte isolation within the new visit.
 const restored=await snapshot()
 const progress=raw=>JSON.parse(JSON.parse(raw)['yitai:test:progress'])
 assert.equal(progress(restored).id,progress(before).id)
 assert.ok(Math.abs(progress(restored).time-progress(before).time)<0.001)
 const saved=await page.evaluate(()=>JSON.stringify(sessionStorage))
 assert.ok(saved.includes('1high')&&!/music.invalid|lx.send|provider.invalid/.test(saved))
 await button('播放').click()
 const previousMedia=audio.length
 await playing('blob:')
 assert.equal(audio.length,previousMedia)
 await button('展开播放页与歌词').click()
 await button('手动查找测试').waitFor()
 assert.equal(lookups,1)
 await button('收起播放页').click()
 await page.waitForFunction(()=>document.querySelector('audio').currentTime>=2)
 await button('酷狗').click()
 await input.fill('故障')
 await input.press('Enter')
 await page.getByText('目录不可用').waitFor()
 await playing('blob:')
 const count=requests.length
 await button('酷我').click()
 assert.equal(await button('酷我').getAttribute('aria-pressed'),'true')
 assert.equal(requests.length,count)
 await input.fill('酷我测试')
 await input.press('Enter')
 await page.getByText('酷我样本',{exact:true}).waitFor()
 assert.equal(requests.at(-1).source,'kw')
 await page.getByLabel('在线音质').selectOption('320k')
 brokenMedia=true
 await page.getByText('酷我样本',{exact:true}).click()
 await page.getByText(/音频组件未接管页面/).waitFor()
 brokenMedia=false
 await button('播放').click()
 await playing('/kw.wav')
 await button('暂停').click()
 await button('展开播放页与歌词').click()
 await button('开场测试').waitFor()
 assert.equal(saves,0)
 await button('保存到 VPS').click()
 await page.getByText(/已提交曲库扫描/).waitFor()
 await button('关闭保存提示').click()
 await button('保存到 VPS').click()
 await page.getByText(/该歌曲已保存/).waitFor()
 await button('关闭保存提示').click()
 assert.equal(saves,2)
 await button('跳转测试').click()
 await page.waitForFunction(()=>document.querySelector('audio').currentTime>=3)
 await page.locator('.verses button[aria-current=true]').filter({hasText:'跳转测试'}).waitFor()
 for(const width of [320,390,1152,390]){
   await page.setViewportSize({width,height:844})
   if(process.env.ONLINE_CAPTURE)await page.screenshot({path:process.env.ONLINE_CAPTURE+'/'+width+'.png'})
   const art=await page.locator('.disc-art').boundingBox()
   assert.ok(Math.abs(art.width-art.height)<1)
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 }
 await page.locator('.verses').dispatchEvent('wheel')
 await button('回到当前行').click()
 await button('收起播放页').click()
 assert.equal(await page.locator('audio').evaluate(el=>el.crossOrigin),'anonymous')
 await page.locator('.online').getByText('酷我样本',{exact:true}).click()
 await playing('blob:')
 await button('展开播放页与歌词').click()
 await button('开场测试').waitFor()
 await button('保存到 VPS').click()
 await page.getByText(/含歌词/).waitFor()
 await button('关闭保存提示').click()
 await button('收起播放页').click()
 // Same-length corruption passes metadata checks. Retry the original online
 // track before considering another source, retaining its lyric selection.
 await page.evaluate(async()=>{
   const db=await new Promise(resolve=>{
     const request=indexedDB.open('yitai-media')
     request.onsuccess=()=>resolve(request.result)
   })
   const tx=db.transaction(['media','content'],'readwrite')
   const all=tx.objectStore('media').getAll()
   all.onsuccess=()=>{
     for(const {scope,key,size} of all.result){
       if(scope==='online:scope' && key.startsWith('audio:') && key.includes('"kw"'))
         tx.objectStore('content').put(new Blob([new Uint8Array(size)]),[scope,key])
     }
   }
   await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=reject})
   db.close()
 })
 await page.locator('.online').getByText('酷我样本',{exact:true}).click()
 await playing('/kw.wav')
 await button('设置').click()
   await button('在线缓存').click()
 await cache.getByRole('button',{name:'清理缓存'}).click()
 await cache.getByText('已用 0 B').waitFor()
 await button('关闭设置').click()
 await switchCache(false)
 await button('酷狗').click()
 await page.getByLabel('在线音质').selectOption('320k')
 await input.fill('钢琴')
 await page.locator('.online').getByRole('button',{name:'歌单',exact:true}).click()
 await assert.equal(await card.inputValue(),'钢琴')
 await card.press('Enter')
 await page.getByText('钢琴曲集').click()
 await page.getByText(/仅显示部分/).waitFor()
 await page.getByText('样例A',{exact:true}).click()
 await playing('/Ahigh.wav')
 await page.locator('audio').evaluate(el=>{el.currentTime=5.8})
 await playing('/Bhigh.wav')
 assert.deepEqual(requests.at(-1),{kind:'detail',id:'5'})
 await page.getByRole('button',{name:/^播放队列/}).click()
 await button('移出队列').last().click()
 await button('移出队列').click()
 await page.getByText(/队列为空/).waitFor()
 // Build a mixed queue from different searches without changing the V1 queue.
 await button('返回搜索').click()
 const previous=requests.length
 await button('私人曲库').click()
 await input.fill('private-only')
 await input.press('Enter')
 await page.locator('.online').getByText('私人歌曲',{exact:true}).waitFor()
 await button('加入队列').click()
 assert.equal(requests.length,previous)
 await button('综合').click()
 assert.equal(requests.length,previous)
 await input.fill('合并')
 await input.press('Enter')
 await page.locator('.online').getByText('样例1',{exact:true}).waitFor()
 await page.locator('.online').getByText('酷我样本',{exact:true}).waitFor()
 assert.deepEqual(requests.slice(previous).map(r=>r.source).sort(),['kg','kw','wy'])
 assert.deepEqual(await page.locator('.results h3').allTextContents(),['私人曲库','酷我','酷狗','网易云'])
 for(const width of [320,390,1024,390]){
   await page.setViewportSize({width,height:844})
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 }
 const add=async name=>page.locator('.results').filter({hasText:name}).getByRole('button',{name:'加入队列'}).first().click()
 await add('酷我样本')
 await add('私人歌曲')
 await button('播放队列 (3)').click()
 await button('播放').click()
 await playing('/rest/stream')
 await button('展开播放页与歌词').click()
 await button('曲库歌词测试').waitFor()
 assert.equal(await button('保存到 VPS').count(),0)
 assert.equal(lookups,1)
 const finish=()=>page.locator('audio').evaluate(el=>{el.currentTime=5.8})
 await finish()
 await playing('/kw.wav')
 await button('开场测试').waitFor()
 assert.equal(await button('曲库歌词测试').count(),0)
 await button('收起播放页').click()
 await finish()
 await playing('/rest/stream')
 assert.equal(await page.locator('audio').evaluate(el=>el.crossOrigin),null)
 assert.equal(await page.locator('audio').evaluate(el=>new URL(el.src).searchParams.has('cache')),false)
 assert.equal(await snapshot(),restored)
 await page.getByLabel('播放模式').selectOption('one')
 await finish()
 await page.waitForFunction(()=>{const el=document.querySelector('audio');return !el.paused && el.currentTime>0 && el.currentTime<1})
 await page.getByLabel('播放模式').selectOption('shuffle')
 await button('下一首').click()
 await playing('/kw.wav')
 await button('上一首').click()
 await playing('/rest/stream')
 await page.getByLabel('播放模式').selectOption('list')
 await button('下一首').click()
 await page.locator('.entry-line.selected').getByText('1',{exact:true}).waitFor()
 await page.reload()
 await button('播放队列 (3)').click()
 assert.ok(!await page.evaluate(()=>/never-store.flac|跳转测试|开场测试/.test(JSON.stringify(sessionStorage))))
 await button('播放').click()
 await playing('/rest/stream')
 sourcesAvailable=false
 await button('下一首').click()
 await page.getByText(/原音源已移除/).waitFor()
 await button('跳过').click()
 await page.locator('.entry-line.selected').getByText('3',{exact:true}).waitFor()
 await playing('/rest/stream')
 await button('返回搜索').click()
 await input.fill('故障')
 await input.press('Enter')
 await page.getByText('目录不可用').waitFor()
 await page.locator('.online').getByText('私人歌曲',{exact:true}).click()
 await playing('/rest/stream')
 await page.reload()
 await button('添加音源').waitFor()
 await input.fill('旧搜索')
 await input.press('Enter')
 await page.locator('.online').getByText('私人歌曲',{exact:true}).waitFor()
 await page.getByText('正在查询酷狗…').waitFor()
 await input.fill('无音源')
 await input.press('Enter')
 await page.locator('.online').getByText('样例1',{exact:true}).waitFor()
 const oldResponse=page.waitForResponse(r=>r.url().endsWith('/onlineCatalog') && r.request().postDataJSON().query==='旧搜索')
 release()
 await (await oldResponse).finished()
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
 assert.equal(await page.getByText('样例old',{exact:true}).count(),0)
 await page.locator('.online').getByText('私人歌曲',{exact:true}).click()
 await playing('/rest/stream')
 assert.equal(await snapshot(),restored)
 const stored=await page.evaluate(()=>JSON.stringify(localStorage))
 assert.ok(!/secret|music.invalid|Ahigh|Bhigh|lx.send/.test(stored)&&stored.includes('private'))
 enabled=false
 await button('返回私人曲库').click()
 await page.waitForURL(origin+'/')
 await page.locator('.track').first().waitFor()
 assert.equal(await button('在线音乐').count(),0)
 await page.locator('.track').first().click()
 await playing('/rest/stream')
 enabled=true
 for(const path of ['/', '/online/']){
   signedIn=true
   await page.goto(origin+path)
   await page.locator('header').getByRole('button',{name:'退出登录'}).click()
   await page.locator('form.login').waitFor()
 }
 assert.equal(logouts,2)
 assert.deepEqual(errors,[])
 assert.deepEqual(unexpected,[])
 await context.close()
 await testNativeAudio()
 console.log('Private-only and combined search, mixed playback, queue isolation, play modes, unavailable sources and media privacy, cache replay, isolation, eviction and paired lyrics passed',browser.version())
} finally {await browser.close()}

// Same host on different ports shares cookies even with third-party cookies blocked.
async function testNativeAudio(){
 const helper=ts.transpileModule(readFileSync('src/onlineMedia.ts','utf8'),{
   compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}
 }).outputText
 const received=[]
 const media=createServer((req,res)=>{
   received.push(req.headers)
   if(req.url==='/redirect')return res.writeHead(302,{location:'/tone'}).end()
   res.writeHead(200,{'Content-Type':'audio/wav'}).end(tone(3))
 })
 const app=createServer((req,res)=>{
   if(req.url==='/mediaStore'){
     const store=ts.transpileModule(readFileSync('src/mediaStore.ts','utf8'),{
       compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}
     })
     return res.writeHead(200,{'Content-Type':'application/javascript'}).end(store.outputText)
   }
   if(req.url==='/onlineMedia.js')return res.writeHead(200,{'Content-Type':'application/javascript'}).end(helper)
   if(req.url==='/online/')return res.writeHead(200,{'Content-Type':'text/html','Set-Cookie':'probe=1; Path=/'}).end('<audio></audio>')
   const f=output.find(f=>f.fileName===req.url.slice(1))
   if(!f)return res.writeHead(404).end()
   res.writeHead(200,{'Content-Type':'application/javascript'}).end(f.code ?? f.source)
 })
 const listen=async server=>{
   await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
   return 'http://127.0.0.1:'+server.address().port
 }
 const context=await browser.newContext()
 try{
   const page=await context.newPage()
   page.setDefaultTimeout(7000)
   await page.goto(await listen(app)+'/online/')
   // Tiny test budget exercises the actual IndexedDB store without huge fixtures.
   assert.deepEqual(await page.evaluate(async()=>{
     const {lookup,configure,onlineScope,saveMedia,usage,touch,MiB}=await import('/mediaStore')
     const scope=onlineScope('one')
     const put=async (s,key)=>saveMedia(await lookup(s,key),'test',new Blob(['123']))
     await configure(scope,{limit:6/MiB})
     await put('one','audio:x')
     await put(onlineScope('two'),'audio:x')
     await put(scope,'audio:x')
     await put(scope,'audio:y')
     await new Promise(resolve=>setTimeout(resolve,10))
     const slot=await lookup(scope,'audio:x')
     await touch(slot)
     await put(scope,'lyric:z')
     const kept=!!(await lookup(scope,'audio:x')).entry
     const removed=!(await lookup(scope,'audio:y')).entry
     await configure(scope,{},'lyrics')
     const partial=await usage(scope)
     if(partial.lyrics!==0 || partial.songs!==3)throw Error('partial clean')
     await configure(scope,{},true)
     await saveMedia(slot,'late',new Blob(['abc']))
     return [kept,removed,(await usage(scope)).songs,(await usage(scope)).assets,
       (await usage('one')).songs,(await usage(onlineScope('two'))).songs]
   }),[true,true,0,0,3,3])
   const libraryWorker=output.find(f=>/^media-worker-[\w-]+\.js$/.test(f.fileName))
   assert.ok(libraryWorker,'versioned library worker at the site root')
   await page.evaluate(async name=>{
     const reg=await navigator.serviceWorker.register('/'+name,{type:'module',updateViaCache:'none'})
     if(new URL(reg.scope).pathname!=='/')throw Error('incorrect library scope')
   },libraryWorker.fileName)
   await page.waitForFunction(name=>navigator.serviceWorker.controller?.scriptURL.endsWith('/'+name),libraryWorker.fileName)
   const target=await listen(media)
   assert.ok((await context.cookies(target)).some(c=>c.name==='probe'))
   const start=()=>page.evaluate(async()=>{
     const media=await import('/onlineMedia.js')
     media.registerOnlineMedia()
     return media.anonymousAudioWorker()
   })
   assert.equal(await start(),true)
   const cdp=await context.newCDPSession(page)
   await Promise.all([page.waitForEvent('load'),cdp.send('Page.reload',{ignoreCache:true})])
   assert.equal(await page.evaluate(()=>!!navigator.serviceWorker.controller),false)
   assert.equal(await start(),true,'reclaim after hard reload')
   for(const message of ['anonymous-audio','anonymous-audio-https']){
     assert.equal(await page.evaluate(message=>new Promise(resolve=>{
       const {port1,port2}=new MessageChannel()
       port1.onmessage=event=>{port1.close();resolve(event.data)}
       setTimeout(()=>resolve(false),1000)
       navigator.serviceWorker.controller.postMessage(message,[port2])
     }),message),true)
   }
   await page.evaluate(url=>{
     const el=document.querySelector('audio')
     el.src=url
     void el.play()
   },target+'/redirect')
   await page.waitForFunction(()=>document.querySelector('audio').currentTime>0)
   assert.ok(received.length>=2)
   for(const headers of received){
     assert.equal(headers.cookie,undefined)
     assert.equal(headers.referer,undefined)
   }
 }finally{
   await context.close()
   media.close()
   app.close()
 }
}

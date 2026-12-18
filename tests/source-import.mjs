import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'

const fixture = {
  name: 'source-import-test',
  resolveId(id) { if (id === 'fixture') return id },
  load(id) {
    if (id === 'fixture') return `
      import { createApp, h, reactive } from 'vue'
      import SourceSettings from '/src/SourceSettings.vue'
      import { bindAccount } from '/src/api.ts'
      import '/src/style.css'
      import { runLX } from '/src/lx.ts'
      import { catalogTrack, availableQualities } from '/src/lxCatalog.ts'
      window.catalogTrack = catalogTrack
      window.availableQualities = availableQualities
      window.runLX = runLX
      window.added = []
      const account = reactive({scope:'alice',username:'测试',remember:false,admin:false})
      window.setAdmin = value=>{account.admin=value}
      bindAccount(account)
      let sources = []
      window.fetch = async (path, options) => {
        if (path === 'https://example.invalid/source.js' && options.credentials === 'omit' &&
            options.referrerPolicy === 'no-referrer' && !options.headers) return new Response(window.sample)
        if (options.headers['X-Yitai-Account'] !== account.scope) throw Error('wrong account')
        if (path === '/api/downloadSource') {
          window.downloads.push(JSON.parse(options.body).url)
          return Response.json({name:'download.js',script:window.downloadSample})
        }
        if (path === '/api/sourceScript') return new Response(window.sample)
        if (path === '/api/sources') return Response.json(sources)
        if (path === '/api/addSource') {
          const source = JSON.parse(options.body.get('confirmed'))
          if (source.name && !(await options.body.get('script').text()).includes('window.added')) throw Error('file missing')
          window.latestSource=source
          window.added.push(source.name || source.url)
          source.id = String(window.added.length)
          sources.push(source)
          return Response.json(source)
        }
        if (path === '/api/removeSource') {
          sources = sources.filter(item => item.id !== JSON.parse(options.body).id)
          return Response.json(true)
        }
        throw Error('unexpected request')
      }
      createApp({
        data:()=>({opened:false}),
        render(){return h('div',[
          h('button',{onClick:()=>{this.opened=true}},'在线音源'),
          this.opened && h('dialog',{open:true},[
            h('button',{onClick:()=>{this.opened=false}},'返回'),
            h(SourceSettings,{admin:account.admin})
          ])
        ])}
      }).mount('#app')
    `
  }
}
const { output } = await build({
  configFile: false, worker:{ format:"es" }, plugins: [fixture, vue()], logLevel: 'error',
  build: { write: false, rollupOptions: { input: 'fixture' } }
})
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 360, height: 640 } })
  page.setDefaultTimeout(5000)
  const external = []
  const hits = []
  const relays = []
  let relayStatus = 200
  let upstreamStatus = 200, businessCode = 0
  let sampleMode = false
  let startupPaths
  await page.context().addCookies([{name:'session',value:'dummy',url:'https://service.invalid/',sameSite:'None',secure:true}])
  await page.context().route('**/*', async route => {
    const url = route.request().url()
    if (startupPaths) {
      if (url === 'https://player.invalid/api/resolveMusic') {
        const path=new URL(route.request().postDataJSON().address).pathname
        startupPaths.push(path)
        const body=path==='/lx/api/token.php' ? {data:{token:'mock'}} :
          {code:200,url:'https://audio.invalid/song',lrc:'[00:00]sample'}
        return route.fulfill({json:{statusCode:200,headers:{},body}})
      }
      if (new URL(url).origin!=='https://player.invalid') {
        startupPaths.push(new URL(url).pathname)
        return route.fulfill({headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*'},json:{}})
      }
    }
    if (url === 'https://player.invalid/api/resolveMusic') {
      const req=route.request()
      relays.push([req.method(),req.headers()['x-yitai-account'],req.postDataJSON()])
      const body=businessCode ? {code:businessCode} : upstreamStatus===200 ? {url:'https://audio.invalid/demo'} : 'Not Found'
      return route.fulfill({status:relayStatus,json:{statusCode:upstreamStatus,headers:{},body}})
    }
    if (url === 'https://player.invalid/') return route.fulfill({
      contentType:'text/html', body:'<div id="app"></div>'
    })
    const asset = output.find(item => url === 'https://player.invalid/' + item.fileName)
    if (asset) return route.fulfill({contentType:'application/javascript', body:asset.source || asset.code})
    const headers = {'access-control-allow-origin':'*'}
    if (url.startsWith('https://service.invalid/')) {
      const path = new URL(url).pathname.slice(1)
      const req = route.request()
      hits.push({path,headers:await req.allHeaders(),body:req.postData()})
      if (path==='cors') return route.fulfill({headers:{'access-control-allow-origin':'https://other.invalid'},body:'denied'})
      if (path==='redirect') return route.fulfill({status:302,headers:{...headers,location:'https://player.invalid/api/session'}})
      if (path==='slow') await new Promise(resolve => setTimeout(resolve,150))
      if (path==='track') return route.fulfill({headers,json:{url:'https://example.invalid/mock'}})
      return route.fulfill({headers,body:path})
    }
    if (sampleMode) return route.fulfill({headers,json:{code:0,url:'https://example.invalid/mock'}})
    external.push(url)
    return route.abort()
  })
  await page.goto('https://player.invalid/')
  await page.addStyleTag({ content: output.find(item => item.fileName.endsWith('.css')).source })
  await page.addScriptTag({ type: 'module', content: output.find(item => item.type === 'chunk').code })

  const click = name => page.getByRole('button', { name, exact: true }).click()
  await click('在线音源')
  await page.getByText('尚未添加音源').waitFor()
  const added = () => page.evaluate(() => window.added)
  const url = 'https://example.invalid/source.js'
  for (const file of [false, true]) {
    const before = await added()
    for (const action of ['取消', 'Escape', '我已了解，确认添加']) {
      await click('添加音源')
      if (file) {
        await page.locator('input[type=file]').setInputFiles({
          name: 'test.js', mimeType: 'text/javascript', buffer: Buffer.from('window.added.push("ran")')
        })
      } else {
        await page.getByLabel('音源脚本链接').fill(url)
        await click('使用链接')
      }
      await page.getByRole('heading', { name: '添加音源前的免责声明' }).waitFor()
      assert.deepEqual(await added(), before)
      if (action === 'Escape') await page.keyboard.press(action)
      else await click(action)
      await page.locator('dialog dialog').waitFor({ state: 'hidden' })
    }
    await page.getByText(file ? "test.js" : url, {exact:true}).waitFor()
    assert.deepEqual(await added(), [...before, file ? 'test.js' : url])
  }
  await click('返回')
  await click('在线音源')
  await page.getByText('test.js', {exact:true}).waitFor()
  await page.getByText(url, {exact:true}).waitFor()
  const sample = `
    if (typeof document !== 'undefined' || typeof fetch !== 'undefined' || typeof self !== 'undefined'
        || typeof indexedDB !== 'undefined' || typeof localStorage !== 'undefined') throw Error()
    const {on,send,EVENT_NAMES} = globalThis.lx
    on(EVENT_NAMES.request, async ({action,source,info}) => {
      if (action !== 'musicUrl' || source !== 'wy' || info.type !== '128k') throw Error()
      return 'https://example.invalid/' + info.musicInfo.id
    })
    const timer = setTimeout(() => { throw Error() },0)
    clearTimeout(timer)
    setTimeout(() => send(EVENT_NAMES.inited, {status:true, sources:{wy:{actions:['musicUrl'],qualitys:['128k']}}}),5)
  `
  await page.evaluate(code => {window.sample=code}, sample)
  for (const n of [0,1]) {
    await page.getByRole('button', {name:'检查',exact:true}).nth(n).click()
    await page.getByText('网易云 128k').waitFor()
    await page.getByText('初始化通过', {exact:false}).waitFor()
  }
  const cancelled = await page.evaluate(async code => {
    const controller = new AbortController()
    const task = window.runLX(code, undefined, controller.signal)
    controller.abort()
    return task.catch(e => e.message)
  }, sample)
  assert.equal(cancelled,'已取消检查')
  const result = await page.evaluate(code => window.runLX(code,{
    source:'wy',quality:'128k',musicInfo:{id:'demo'}
  }), sample)
  assert.equal(result.url,'https://example.invalid/demo')
  const annotated = `/**
   * @name 示例 🌷
   * @version 1
   * @author demo
   * @homepage https://example.invalid/
   * @description two words
   */
   const meta = lx.currentScriptInfo
   const {crypto,buffer} = lx.utils
   if (crypto.md5(meta.name) !== '6ac9c95476a251aa74701ee428c8b35f') throw Error()
   const hex = buffer.bufToString(buffer.from(meta.name), 'hex')
   if (hex !== 'e7a4bae4be8b20f09f8cb7' || buffer.bufToString(buffer.from(hex,'hex')) !== meta.name) throw Error()
   if (typeof module !== 'undefined' || typeof lxRawScript !== 'undefined') throw Error()
   if (meta.name !== '示例 🌷' || meta.version !== '1' || meta.author !== 'demo' ||
       meta.description !== 'two words' || meta.homepage !== 'https://example.invalid/' ||
       !meta.rawScript.endsWith('// end') || !meta.rawScript.startsWith('/**')) throw Error()
   ${sample}
   // end`.replaceAll('\n','\r\n')
  await page.evaluate(code => window.runLX(code), annotated)
  await page.evaluate(code => window.runLX(code),
    'if (lx.currentScriptInfo.version !== "") throw Error()\n' + sample + '\n/** @version 2 */')
  await assert.rejects(page.evaluate(code => window.runLX(code,{
    source:'wy',quality:'128k',musicInfo:{id:'demo'}
  }),sample.replace('https://example.invalid/', 'javascript:')), /未能解析/)
  for (const [code, error] of [
    ["for(let i=0;i<7;i++)lx.request('https://player.invalid/',{},()=>{})", /超过限制/],
    ['while(true){}', /超时/],
    ['document.cookie', /初始化失败/],

    ['throw Error("private")', /初始化失败/],
    [sample.replace('status:true','status:false'), /未识别/],
    ['void 0', /未识别/]
  ]) await assert.rejects(page.evaluate(script => window.runLX(script),code),error)
  const connected = `
    lx.on('request', ({info}) => new Promise((resolve,reject) => {
      lx.request('https://service.invalid/track', {
        method:'POST',form:{id:info.musicInfo.id},headers:{'X-Yitai-Account':'invalid','X-Yitai':'1'}
      }, (err,resp,body) => {
        if (err || resp.statusCode !== 200 || resp.body !== body) reject()
        else resolve(body.url)
      })
    }))
    const cancel = lx.request('https://service.invalid/cancelled',{},()=>{throw Error()})
    cancel()
    Promise.all(['init','parallel'].map(path => new Promise((resolve,reject) => {
      lx.request('https://service.invalid/' + path, {}, (err,resp,body) => {
        if (err || body !== path) reject()
        else resolve()
      })
    }))).then(() => lx.send('inited', {sources:{wy:{actions:['musicUrl'],qualitys:['320k']}}}))
  `
  await page.evaluate(code => {window.sample=code}, connected)
  await page.getByRole('button', {name:'检查',exact:true}).first().click()
  await page.getByText('联网初始化通过', {exact:false}).waitFor()
  const resolved = await page.evaluate(code => window.runLX(code,{
    source:'wy',quality:'320k',musicInfo:{id:'a b'}
  }),connected)
  assert.equal(resolved.url, 'https://example.invalid/mock')
  assert.deepEqual(hits.map(h=>h.path).sort(),['init','init','parallel','parallel','track'])
  assert.equal(hits.find(h=>h.path==='track').body,'id=a+b')
  for (const hit of hits) {
    for (const name of ['cookie','referer','authorization','x-yitai-account','x-yitai'])
      assert.equal(hit.headers[name],undefined)
  }
  for (const endpoint of ['https://player.invalid/api/session','https://service.invalid/cors','https://service.invalid/redirect']) {
    await assert.rejects(page.evaluate(url => window.runLX(
      "lx.request('" + url + "',{},(err)=>{ if (!err) throw Error() })"
    ),endpoint),/音源请求失败/)
  }
  await assert.rejects(page.evaluate(() => window.runLX(
    "lx.request('http://service.invalid/track',{},()=>{})"
  )),/HTTP 接口.*HTTPS 页面/)
  const relay = () => page.evaluate(() => window.runLX(`
    lx.request('https://service.invalid/cors',{},()=>{})
    lx.on('request',()=>new Promise((resolve,reject)=>{
      lx.request('http://provider.invalid/track',{headers:{
        'User-Agent':'source','Ver':'1','Cookie':'secret','Authorization':'secret','X-Yitai-Account':'wrong'
      }},(err,res)=>err?reject(err):resolve(res.body.url))
    }))
    lx.send('inited',{sources:{kg:{actions:['musicUrl'],qualitys:['128k']}}})
  `,{source:'kg',quality:'128k',musicInfo:{}},undefined,'alice'))
  assert.equal((await relay()).url,'https://audio.invalid/demo')
  assert.deepEqual(relays,[['POST','alice',{address:'http://provider.invalid/track',headers:{'user-agent':'source',ver:'1'}}]])
  businessCode=403
  await assert.rejects(relay(),/音源返回业务码 403/)
  businessCode=0
  upstreamStatus=404
  await assert.rejects(relay(),/取址接口返回 HTTP 404/)
  upstreamStatus=403
  await assert.rejects(relay(),/取址接口返回 HTTP 403/)
  upstreamStatus=200
  relayStatus=403
  await assert.rejects(relay(),/服务器未允许/)
  relayStatus=502
  await assert.rejects(relay(),/服务器无法/)
  await assert.rejects(page.evaluate(() => window.runLX(
    "lx.request('https://service.invalid/slow',{timeout:30},()=>{})"
  )),/脚本检查超时/)
  await assert.rejects(page.evaluate(() => window.runLX(`
    lx.on('request',()=>new Promise((resolve,reject)=>{
      lx.request('https://service.invalid/slow',{timeout:30},err=>err?reject(err):resolve())
    }))
    lx.send('inited',{sources:{kg:{actions:['musicUrl'],qualitys:['128k']}}})
  `,{source:'kg',quality:'128k',musicInfo:{}})),/获取播放地址超时/)
  const songs = [
    {source:'kw', musicRid:'MUSIC_100'},
    {source:'wy', id:101},
    {source:'kg', audioId:102, types:[{type:'128k',hash:'low'},{type:'320k',hash:'high'},{type:'flac'}]},
    {source:'tx', mid:'MID103',songId:103,strMediaMid:'MEDIA103'},
    {source:'mg', songId:104,copyrightId:'COPY104'}
  ].map(song => ({...song,name:'同名歌曲',singer:'测试歌手'}))
  const mappingScript = `
    lx.on('request',async ({source,action,info}) => {
      const m = info.musicInfo
      if (action !== 'musicUrl' || source !== m.source || info.type !== '320k') throw Error()
      return 'https://example.invalid/' + [source,m.songmid,m.hash,m.songId,m.strMediaMid,m.copyrightId].join('/')
    })
    lx.send('inited',{sources:Object.fromEntries(['kw','kg','tx','wy','mg'].map(source =>
      [source,{actions:['musicUrl'],qualitys:['128k','320k','flac']}]))})
  `
  const mapping = await page.evaluate(async ({script,songs}) => {
    const {capabilities} = await window.runLX(script)
    const urls = []
    for (const song of songs) {
      const track = window.catalogTrack(song,'320k',capabilities)
      urls.push((await window.runLX(script,track)).url)
    }
    return {urls,kg:window.availableQualities(songs[2],capabilities)}
  }, {script:mappingScript,songs})
  assert.deepEqual(mapping.kg,['128k','320k'])
  assert.deepEqual(mapping.urls,[
    'kw/100////','wy/101////','kg/102/high///','tx/MID103//103/MEDIA103/','mg/104////COPY104'
  ].map(path=>'https://example.invalid/'+path))
  await assert.rejects(page.evaluate(song=>window.catalogTrack(song,'flac',{kg:['flac']}),songs[2]),/不支持/)
  await assert.rejects(page.evaluate(song=>window.catalogTrack(song,'320k',{wy:['320k']}),songs[0]),/不支持/)
  await assert.rejects(page.evaluate(song=>window.catalogTrack({...song,mid:''},'320k',{tx:['320k']}),songs[3]),/标识/)
  sampleMode = true
  for (const path of process.argv.slice(2)) {
    const code = await readFile(path,'utf8')
    const check = await page.evaluate(script => window.runLX(script).catch(e=>e.message), code)
    console.log(check)
    if (typeof check !== 'string') {
      for (const song of songs) {
        const matched = await page.evaluate(({script,song,capabilities}) =>
          window.runLX(script, window.catalogTrack(song,'320k',capabilities))
            .then(result => result.url === 'https://example.invalid/mock', () => false),
          {script:code,song,capabilities:check.capabilities})
        console.log(song.source,'mock musicUrl response matched:', matched)
      }
    }
  }
  sampleMode = false
  await page.getByRole('button', {name:'移除',exact:true}).first().click()
  await page.getByText(url, {exact:true}).waitFor({state:'detached'})
  await click('移除')
  await page.getByText('尚未添加音源').waitFor()
  const sharedScript=`
    // window.added must remain untouched in the host
    lx.on('request',({info})=>new Promise(()=>lx.request(
      'http://provider.invalid/track/'+info.musicInfo.hash,{},()=>{})))
    lx.send('inited',{sources:{kg:{actions:['musicUrl'],qualitys:['128k']}}})
  `
  await page.evaluate(()=>window.setAdmin(true))
  await click('添加音源')
  await page.locator('input[type=file]').setInputFiles({
    name:'shared.js',mimeType:'text/javascript',buffer:Buffer.from(sharedScript)
  })
  await page.getByText(/获授权的账号可以读取/).waitFor()
  assert.equal(await page.evaluate(()=>window.latestSource.shared),false)
  await click('我已了解，确认添加')
  await page.getByText('已为获授权的账号添加音源').waitFor()
  assert.deepEqual(await page.evaluate(()=>[window.latestSource.shared,window.latestSource.resolver]),
    [true,'http://provider.invalid/track/0123456789abcdef0123456789abcdef'])
  assert.equal(await page.getByRole('button',{name:'移除',exact:true}).count(),1)
  await page.evaluate(script=>{window.downloads=[];window.downloadSample=script},sharedScript)
  for(const action of ['取消','我已了解，确认添加']){
    await click('添加音源')
    await page.getByLabel('音源脚本链接').fill(url)
    await click('使用链接')
    await page.getByText(/VPS 会从公网 HTTPS/).waitFor()
    assert.deepEqual(await page.evaluate(()=>window.downloads),[])
    await click(action)
  }
  await page.getByText('download.js',{exact:true}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.downloads),[url])
  assert.deepEqual(await page.evaluate(()=>[window.latestSource.shared,window.latestSource.name,!!window.latestSource.url]),[true,'download.js',false])
  relayStatus=200
  upstreamStatus=200
  relays.length=0
  await page.evaluate(()=>window.runLX(`
    lx.request('https://provider.invalid/lx/api/token.php?device_id=demo',{headers:{'X-Client':'demo'}},()=>{
      lx.send('inited',{sources:{kw:{actions:['musicUrl'],qualitys:['128k']}}})
    })
    lx.on('request',()=>new Promise(resolve=>lx.request(
      'https://provider.invalid/lx/api/?source=kw&songmid=1&quality=128k',
      {headers:{'X-Client':'demo','X-Token':'temporary','Cookie':'private','Authorization':'private'}},
      (err,res)=>resolve(res.body.url))))
  `,{source:'kw',quality:'128k',musicInfo:{}},undefined,'alice',false,'musicUrl','sample'))
  assert.deepEqual(relays.map(([method,scope,input])=>[method,scope,input.sourceId,input.headers]),[
    ['POST','alice','sample',{'x-client':'demo'}],
    ['POST','alice','sample',{'x-client':'demo','x-token':'temporary'}]
  ])
  await page.evaluate(()=>window.setAdmin(false))
  await page.getByText('shared.js',{exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'移除',exact:true}).count(),0)
  assert.deepEqual(external, [])
  // Optional local fixture stays out of the repository and every request is mocked.
  if(process.env.XINGHAI_FIXTURE){
    const script=await readFile(process.env.XINGHAI_FIXTURE,'utf8')
    for (const modified of [false,true]){
      startupPaths=[]
      const result=await page.evaluate(code=>window.runLX(code,
        {source:'kg',quality:'128k',musicInfo:{songmid:'1',hash:'sample'}},
        undefined,'alice',false,'musicUrl','sample'),modified?script.replace('    probeDomains();',''):script)
      assert.equal(result.url,'https://audio.invalid/song')
      assert.equal(result.lyric,'[00:00]sample')
      for(const path of ['/lx/api/token.php','/lx/api/'])assert.ok(startupPaths.includes(path))
      for(const path of ['/ip.php','/lx/versionh2.php'])assert.equal(startupPaths.includes(path),modified)
    }
    console.log('Verified startup checks, token, playback URL and lyrics')
  }
  console.log('Source confirmation passed', browser.version())
} finally {
  await browser?.close()
}

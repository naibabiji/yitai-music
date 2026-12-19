// Run without an account or live gateway. File bodies stay in the local test browser.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {writeFile,readFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {build} from 'vite'
import vue from '@vitejs/plugin-vue'

const fixture={
  name:'upload-test',
  resolveId(id){if(id==='fixture')return id},
  load(id){if(id==='fixture')return `
    import {createApp} from 'vue'
    import Upload from '/src/UploadSongs.vue'
    window.sent=[]
    XMLHttpRequest.prototype.send=function(body){
      const plan=JSON.parse(body.get('plan'))
      window.sent.push({plan,files:body.getAll('file')})
      Object.defineProperties(this,{status:{value:200},response:{value:plan.paths}})
      this.onload()
    }
    createApp(Upload,{active:true,folder:'music'}).mount('#app')
  `}
}
const {output}=await build({configFile:false,worker:{format:'es'},plugins:[fixture,vue()],logLevel:'error',
  build:{write:false,rollupOptions:{input:'fixture'}}})
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage({viewport:{width:360,height:720}})
  let conflict=false,loadedFallback=false
  const requests=[]
  await page.route('**/*',route=>{
    const req=route.request()
    const {origin,pathname}=new URL(req.url())
    if(origin!=='https://localhost')return route.abort()
    if(pathname==='/')return route.fulfill({contentType:'text/html',body:
      '<meta charset="utf-8"><div id="app"></div><script type="module" src="/'+output.find(x=>x.isEntry).fileName+'"></script>'})
    if(pathname==='/api/uploadCheck'){
      const {paths}=req.postDataJSON()
      requests.push(paths)
      return route.fulfill({json:paths.map(path=>conflict?{path,size:5000,modified:1}:null)})
    }
    if(pathname.startsWith('/api/'))return route.fulfill({json:{dirs:['music'],free:1e8,Scanning:false}})
    const asset=output.find(x=>'/'+x.fileName===pathname)
    if(!asset)return route.abort()
    if(pathname.includes('mediabunny-aac-encoder'))loadedFallback=true
    const forceFallback=process.env.TEST_WASM&&pathname.includes('audioConvertWorker')
    return route.fulfill({contentType:'application/javascript',body:(forceFallback?'self.AudioEncoder=undefined;':'')+(asset.code??asset.source)})
  })
  await page.goto('https://localhost/')
  const upload=page.locator('input[type=file]').first()
  const policy=page.getByLabel('转换策略')
  const quality=page.getByLabel('上传方式')
  const status=page.getByRole('status')
  const done=()=>page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('已上传'),null,{timeout:120000})
  assert.equal(await quality.inputValue(),'0')
  assert.equal(loadedFallback,false)
  await quality.selectOption('192')
  assert.equal(await policy.inputValue(),'lossless')
  if(process.argv[2]){
    const start=Date.now()
    await upload.setInputFiles(process.argv[2])
    await done()
    assert.equal(await page.getByRole('alert').count(),0,await page.getByRole('alert').allTextContents().then(a=>a.join()))
    const result=await page.evaluate(async()=>{
      const file=sent[0].files[0]
      const audio=new Audio(URL.createObjectURL(file))
      await new Promise((resolve,reject)=>{audio.onloadedmetadata=resolve;audio.onerror=reject})
      return {size:file.size,duration:audio.duration,ms:performance.now()}
    })
    console.log('Sample',result,Date.now()-start)
    if(process.argv[3]){
      const encoded=await page.evaluate(()=>new Promise(resolve=>{
        const reader=new FileReader()
        reader.onload=()=>resolve(reader.result.split(',')[1])
        reader.readAsDataURL(sent[0].files[0])
      }))
      await writeFile(process.argv[3],Buffer.from(encoded,'base64'))
    }
    await page.evaluate(()=>sent.length=0)
    requests.length=0
  }
  const wav=Buffer.alloc(44+44100*2)
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8)
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22)
  wav.writeUInt32LE(44100,24);wav.writeUInt32LE(88200,28);wav.writeUInt16LE(2,32)
  wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40)
  const song={name:'track.WAV',mimeType:'audio/wav',buffer:wav}
  const lyric={name:'track.lrc',mimeType:'text/plain',buffer:Buffer.from('lyric')}
  await upload.setInputFiles(song)
  await page.getByText('取消转换和后续上传').click({force:true})
  await done()
  assert.equal(requests.length,0)
  await upload.setInputFiles([song,lyric])
  await done()
  assert.deepEqual(requests[0],['music/track.m4a','music/track.lrc'])
  const files=await page.evaluate(()=>sent[0].files.map(f=>f.name))
  assert.deepEqual(files,['track.m4a','track.lrc'])
  conflict=true
  await upload.setInputFiles(song)
  await page.getByRole('button',{name:'跳过'}).click()
  await done()
  assert.match(await status.textContent(),/跳过 1/)
  conflict=false
  await upload.setInputFiles({...song,name:'invalid.flac',buffer:Buffer.from('invalid')})
  await page.getByRole('alert').waitFor()
  assert.equal(requests.length,2)
  await quality.selectOption('0')
  await page.getByText('重试失败文件').click()
  await done()
  assert.deepEqual(requests[2],['music/invalid.flac'])
  await quality.selectOption('256')
  // Reuse the actual encoded audio to check the default M4A passthrough.
  await upload.evaluate(input=>{
    const data=new DataTransfer()
    data.items.add(sent[0].files[0])
    input.files=data.files
    input.dispatchEvent(new Event('change'))
  })
  await done()
  assert.deepEqual(requests[3],['music/track.m4a'])
  assert.ok(await page.evaluate(()=>sent.at(-1).files[0].size===sent[0].files[0].size))
  const dir=process.env.AUDIO_SAMPLES
  if(dir){
    await quality.selectOption('192')
    const batch=async(mode,names,changed,larger)=>{
      await policy.selectOption(mode)
      await page.evaluate(()=>sent.length=0)
      await upload.setInputFiles(names.map(name=>dir+'/'+name))
      await done()
      const errors=await page.getByRole('alert').allTextContents()
      assert.deepEqual(errors,[])
      const results=await page.evaluate(()=>sent.map(({files:[f]})=>[f.name,f.size]))
      assert.equal(results.length,names.length)
      for(const [i,name] of names.entries()){
        const converted=changed.includes(name)
        assert.equal(results[i][0],converted?name.replace(/\.[^.]+$/,'.m4a'):name)
        const source=await readFile(dir+'/'+name)
        if(converted)assert.ok(results[i][1]<source.length,name)
        else{
          const hash=await page.evaluate(async index=>{
            const bytes=await sent[index].files[0].arrayBuffer()
            return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))
          },i)
          assert.deepEqual(Buffer.from(hash),createHash('sha256').update(source).digest(),name)
        }
      }
      assert.equal(await page.getByText('其中 '+larger+' 首转换后更大',{exact:false}).count(),larger?1:0)
      assert.deepEqual(requests.slice(-names.length),results.map(([name])=>['music/'+name]))
      console.log(mode,results)
    }
    await batch('lossless',['apple.m4a','apple24.m4a','aac.m4a','high.mp3','song.flac'],['apple24.m4a'],2)
    await batch('higher',['high.mp3','equal.mp3','low.mp3','aac.m4a','apple.m4a','apple24.m4a'],['high.mp3','apple24.m4a'],0)
    const all=['low.mp3','aac.m4a','raw.aac','opus.opus','vorbis.ogg']
    await batch('all',[...all,'high.mp3'],['high.mp3'],5)
  }
  if(process.env.TEST_WASM)assert.equal(loadedFallback,true)
  console.log('Fallback loaded:',loadedFallback)
  console.log('Conversion, cancellation, pairing, conflicts, retry and passthrough passed')
}finally{await browser.close()}

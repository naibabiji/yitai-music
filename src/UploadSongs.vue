<script setup lang="ts">
import {nextTick,onUnmounted,ref,shallowRef,watch} from 'vue'
import {api,headers,checkSession} from './api'
import {bytes,message,isLyric,scanLibrary,type Entry,type Library} from './library'
import type {ConversionPolicy} from './audioConvertWorker'
import FolderPicker from './FolderPicker.vue'

type Item={file:File,path:string}
type Choice='skip'|'replace'|'both'|'cancel'
type Existing=((Entry & {version:string})|null)[]
const props=defineProps<{active:boolean,folder?:string}>()
const emit=defineEmits<{refresh:[]}>()
const library=ref<Library>()
const destination=ref<string|null>('')
const status=ref(''),busy=ref(false),progress=ref(0)
const errors=ref<string[]>([]),copies=ref<string[]>([])
const failed=shallowRef<Item[][]>([])
const conflict=shallowRef<{items:Item[],existing:Existing,resolve:(value:Choice)=>void}>()
const remember=ref(false),skip=ref<HTMLButtonElement>()
const date=new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'medium'})
const describe=(size:number,modified:number)=>(size<1024?size+' B':bytes(size))+' · '+date.format(modified)
const transferring=ref(false)
const isAudio=(item:Item)=>/\.(mp3|flac|ogg|opus|m4a|wav|aac)$/i.test(item.path)
const secure=window.isSecureContext
const quality=ref(0)
const policy=ref<ConversionPolicy>('lossless')
const converted=ref(0),kept=ref(0),larger=ref(0)
const conversionStep=ref<''|'检查音轨'|'本地转换'>('')
const savings=ref(0)
let cancelConversion:(()=>void)|undefined
let stopped=false
async function prepare(items:Item[],kbps:number){
  const song=items.find(isAudio)
  if(!song||!kbps)return {items}
  const worker=new Worker(new URL('./audioConvertWorker.ts',import.meta.url),{type:'module'})
  conversionStep.value='检查音轨'
  try{
    const result=await new Promise<{file?:File,larger?:boolean}>((resolve,reject)=>{
      cancelConversion=()=>reject(new DOMException('已取消本地转换','AbortError'))
      worker.onerror=worker.onmessageerror=()=>reject(Error('转换组件加载失败，请刷新重试或选择原样上传'))
      worker.onmessage=({data})=>{
        if(data.error)reject(Error(data.error))
        else if(data.keep||data.file)resolve(data)
        else{
          conversionStep.value='本地转换'
          progress.value=data.progress
        }
      }
      worker.postMessage({file:song.file,kbps,policy:policy.value})
    })
    const {file}=result
    if(!file)return {items,larger:result.larger}
    return {items:items.map(i=>i===song?{file,path:i.path.replace(/\.[^.]+$/,'.m4a')}:i)}
  }finally{
    worker.terminate()
    cancelConversion=undefined
    conversionStep.value=''
  }
}
function answer(choice:Choice){
  conflict.value?.resolve(choice)
  conflict.value=undefined
}
function stop(){
  stopped=true
  cancelConversion?.()
  transferring.value=false
  answer('cancel')
}
onUnmounted(stop)
watch(()=>props.active,async active=>{
  if(!active){stop();return}
  if(busy.value)return
  destination.value=props.folder??''
  quality.value=0
  policy.value='lossless'
  converted.value=kept.value=larger.value=0
  savings.value=0
  status.value=''
  errors.value=[]
  failed.value=[]
  copies.value=[]
  try{library.value=await api<Library>('folders')}
  catch(e){errors.value=[message(e)]}
},{immediate:true})
function ask(items:Item[],existing:Existing){
  remember.value=false
  return new Promise<Choice>(resolve=>{
    conflict.value={items,existing,resolve}
    void nextTick(()=>skip.value?.focus())
  })
}
function send(items:Item[],existing:Existing,choice:string){
  return new Promise<string[]>((resolve,reject)=>{
    const body=new FormData()
    const paths=items.map(i=>i.path),sizes=items.map(i=>i.file.size)
    body.append('plan',JSON.stringify({paths,existing,choice,sizes}))
    for(const {file} of items)body.append('file',file)
    const xhr=new XMLHttpRequest()
    xhr.open('POST','/api/uploadGroup')
    for(const [k,v] of Object.entries(headers))xhr.setRequestHeader(k,v)
    xhr.upload.onprogress=e=>{if(e.lengthComputable)progress.value=Math.round(e.loaded/e.total*100)}
    xhr.responseType='json'
    xhr.onload=()=>{
      checkSession(xhr.status)
      if (xhr.status===200) resolve(xhr.response)
      else reject(Error(xhr.response?.error||'上传失败，请检查代理大小限制'))
    }
    xhr.onerror=xhr.onabort=()=>reject(Error('传输中断，请刷新确认结果'))
    xhr.send(body)
  })
}

// Pair by full relative stem. Unrelated files and repeated copies stay separate.
function add(files:FileList|null){
  if(!files?.length||busy.value)return
  const groups:Item[][]=[]
  const pending=new Map<string,Item[][]>()
  for(const file of Array.from(files)){
    const path=[destination.value,file.webkitRelativePath||file.name].filter(Boolean).join('/')
    const item={file,path}
    if(!isAudio(item)&&!isLyric(path)){groups.push([item]);continue}
    const stem=path.slice(0,path.lastIndexOf('.'))
    const related=pending.get(stem)??[]
    const kind=(i:Item)=>isLyric(i.path)?i.path.slice(-3).toLowerCase():'audio'
    const group=related.find(g=>g.every(i=>kind(i)!==kind(item)))
    if(group)group.push(item)
    else{
      const next=[item]
      groups.push(next)
      related.push(next)
      pending.set(stem,related)
    }
  }
  void run(groups)
}
async function run(groups:Item[][]){
  if(busy.value)return
  busy.value=true
  stopped=false
  transferring.value=true
  errors.value=[]
  copies.value=[]
  failed.value=[]
  converted.value=kept.value=larger.value=0
  savings.value=0
  const kbps=quality.value
  let added=0,replaced=0,skipped=0,failures=0
  const total=groups.reduce((sum,g)=>sum+g.length,0)
  let conflictPolicy:Choice|undefined
  try{
    for(const originals of groups){
      if(stopped)break
      progress.value=0
      const position=(added+replaced+skipped+failures+1)+' / '+total+' · '
      status.value=position+originals[0].path
      try{
        const {items,larger:grew}=await prepare(originals,kbps)
        if(stopped)break
        const paths=items.map(i=>i.path)
        progress.value=0
        status.value='上传 '+position+paths[0]
        const existing=await api<Existing>('uploadCheck',{paths})
        if(stopped)break
        const count=existing.filter(Boolean).length
        let choice:Choice|'new'='new'
        if(count){
          choice=conflictPolicy??await ask(items,existing)
          if(stopped||choice==='cancel'){stopped=true;break}
          if(remember.value)conflictPolicy=choice
          if(choice==='skip'){skipped+=items.length;continue}
        }
        const saved=await send(items,existing,choice)
        if(kbps&&items.some(isAudio)){
          if(grew)larger.value++
          if(items===originals)kept.value++
          else converted.value++
        }
        items.forEach((item,i)=>{savings.value+=originals[i].file.size-item.file.size})
        const overwritten=choice==='replace'?count:0
        added+=items.length-overwritten
        replaced+=overwritten
        if(choice==='both')copies.value.push(...saved)
      }catch(e){
        if(stopped&&e instanceof DOMException&&e.name==='AbortError')break
        failures+=originals.length
        failed.value=[...failed.value,originals]
        errors.value.push(originals.map(i=>i.path).join('、')+' · '+message(e))
      }
    }
    transferring.value=false
    const success=added+replaced
    let scan=''
    if(success){
      status.value='正在扫描曲库…'
      try{scan=await scanLibrary()}catch{scan='文件已保存，请稍后重新扫描'}
      emit('refresh')
      try{library.value=await api<Library>('folders')}catch(e){errors.value.push(message(e))}
    }
    const left=total-success-skipped-failures
    status.value=(stopped?'已取消剩余上传。':'')+'已上传 '+success+' / '+total+' 个文件。'+scan+
      ' 新增 '+added+' · 覆盖 '+replaced+' · 跳过 '+skipped+' · 失败 '+failures+(left?' · 未处理 '+left:'')
  }finally{busy.value=false;transferring.value=false;progress.value=0}
}
function pick(e:Event){
  const el=e.target as HTMLInputElement
  add(el.files)
  el.value=''
}
</script>
<template>
  <section>
    <div v-show="!conflict">
      <FolderPicker v-model="destination" label="上传到" :dirs="library?.dirs??[]" :disabled="busy" @created="library?.dirs.push($event)"/>
      <label class="quality">上传方式
        <select v-model="quality" :disabled="busy">
          <option :value="0">原样上传</option>
          <option :value="128">本地转换 · AAC 128k（省空间）</option>
          <option :value="192">本地转换 · AAC 192k（推荐）</option>
          <option :value="256">本地转换 · AAC 256k（高音质）</option>
        </select>
      </label>
      <template v-if="quality">
        <label class="quality">转换策略
          <select v-model="policy" :disabled="busy">
            <option value="lossless">仅转换无损音频（推荐）</option>
            <option value="higher">仅转换高于 {{quality}} kbps 的音频</option>
            <option value="all">强制转换全部音频</option>
          </select>
        </label>
        <p v-if="policy==='lossless'">仅转 FLAC、PCM 和苹果无损 ALAC，其他已识别音频原样上传。</p>
        <p v-else-if="policy==='higher'">按音轨平均码率判断，{{quality}} kbps 及以下原样上传。有损音频再次压缩可能降低音质。</p>
        <p v-else>所有支持的音频都会重新编码，可能降低音质。</p>
        <p>浏览器逐首转换为 M4A，转换后更大的歌曲改为原样上传。请保持页面打开。</p>
        <p v-if="!secure" role="alert">部分格式需要 HTTPS，请用安全连接打开或选择原样上传。</p>
      </template>
      <div class="drop" @dragover.prevent @drop.prevent="add($event.dataTransfer?.files ?? null)">
        <p>拖入歌曲或歌词，也可以一起上传</p>
        <input ref="songs" hidden multiple type="file" accept=".mp3,.flac,.ogg,.opus,.m4a,.wav,.aac,.lrc,.txt" @change="pick">
        <input ref="folder" hidden type="file" webkitdirectory multiple @change="pick">
        <div class="choices"><button :disabled="busy" @click="($refs.songs as HTMLInputElement).click()">选择歌曲或歌词</button>
        <button :disabled="busy" @click="($refs.folder as HTMLInputElement).click()">选择文件夹</button></div>
        <p>歌词请用同名 LRC 或 TXT（UTF-8），与歌曲放在同一目录。文件夹合并，同名文件会询问。</p>
        <progress v-if="busy" max="100" :value="progress"></progress>
      </div>
      <p v-if="library">可用空间 {{bytes(library.free)}}</p>
      <p role="status"><template v-if="conversionStep">{{conversionStep}}<template v-if="conversionStep==='本地转换'"> {{progress}}%</template> · </template>{{status}}</p>
      <p v-if="converted||kept">已转换 {{converted}} 首 · 原样上传 {{kept}} 首<span v-if="larger">（其中 {{larger}} 首转换后更大）</span></p>
      <p v-if="savings">已减少上传量 {{bytes(savings)}}</p>
      <button v-if="transferring" @click="stop">{{conversionStep?'取消转换和后续上传':'取消后续上传'}}</button>
      <p v-show="!busy" v-for="name in copies" :key="name">另存为 {{name}}</p>
      <p role="alert" v-for="(error,i) in errors" :key="i">{{error}}</p>
      <button v-if="failed.length&&!busy" @click="run(failed)">重试失败文件</button>
    </div>
    <div v-if="conflict" class="conflict" role="group" aria-label="处理同名文件">
      <h3>同名文件已存在</h3>
      <p v-if="conflict.items.length>1">整组处理。覆盖只替换同名文件，其他文件新增。</p>
      <div class="details">
        <article v-for="({file,path},i) in conflict.items" :key="path">
          <strong>{{path}}</strong>
          <p>服务器　{{conflict.existing[i]?describe(conflict.existing[i]!.size,conflict.existing[i]!.modified):'无同名文件'}}</p>
          <p>新文件　{{describe(file.size,file.lastModified)}}</p>
        </article>
      </div>
      <p v-if="conflict.items.every(i=>isLyric(i.path))">仅上传歌词时，保留两者会生成带编号的独立文件，播放仍使用原歌词。</p>
      <p v-else>保留两者时，歌曲和配套歌词统一编号。</p>
      <label><input type="checkbox" v-model="remember">对本批后续所有冲突应用此操作</label>
      <div class="buttons">
        <button ref="skip" @click="answer('skip')">跳过</button>
        <button @click="answer('both')">保留两者</button>
        <button class="replace" @click="answer('replace')">覆盖</button>
        <button @click="stop">取消上传</button>
      </div>
    </div>
  </section>
</template>
<style scoped>
.quality{flex-wrap:wrap}
.quality select{flex:1;min-width:0;max-width:100%;padding:9px;border-radius:9px;border:1px solid var(--line);background:white;color:inherit;font:inherit}
.drop{border:1px dashed #98a8ef;padding:16px 10px;border-radius:14px;margin:14px 0;text-align:center;background:#f3f6ff}
.choices{display:flex;align-items:center;justify-content:center;gap:16px}
button{color:var(--blue);font-weight:600}
p{font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.conflict h3{font-size:17px;margin:12px 0}
.details{max-height:clamp(110px,calc(82dvh - 350px),320px);overflow:auto;margin:12px 0}
article{padding:10px 0;border-block:1px solid var(--line);overflow-wrap:anywhere}
article+article{border-top:none}
label{display:flex;align-items:center;gap:6px;font-size:13px;margin:14px 0}
.buttons{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.buttons button{border:1px solid var(--line);border-radius:10px}
.replace{color:var(--danger,#bc3749)}
@media(max-height:700px){
  .conflict h3{margin:6px 0}
  label,.details{margin:8px 0}
  .details{max-height:clamp(105px,calc(80dvh - 355px),190px)}
}
</style>

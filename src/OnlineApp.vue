<script setup lang="ts">
import { computed, reactive, ref, shallowRef, onUnmounted, watch } from 'vue'
import { Search, Download, LogOut, ListMusic, ChevronUp, ArrowLeft, Play, Pause, SkipBack, SkipForward, X } from '@lucide/vue'
import OnlineCatalog from './OnlineCatalog.vue'
import ModeSwitch from './ModeSwitch.vue'
import OnlineSettings from './OnlineSettings.vue'
import { read, store } from './profile'
import { resetBrowse } from './browseCache'
import { api, connect, type Account } from './api'
import { runLX, type OnlineSong } from './lx'
import NowPlaying from './OnlinePlaying.vue'
import { clearAccountMedia, discard, onlineScope, touch, type Slot } from './mediaStore'
import { openTrack, rememberAudio, rememberLyrics } from './onlineCache'
import Volume from './Volume.vue'
import { scriptFor, clock, isQueueItem, originLabel, type QueueItem } from './onlineQueue'
import { Shuffle, destination, type Action } from './playback'
import { alternatives, retryLimit } from './onlineFallback'
import { anonymousAudioWorker } from './onlineMedia'
import { useMediaSession } from './mediaSession'

const {account}=defineProps<{account:Account}>()
const catalog=ref<InstanceType<typeof OnlineCatalog>>()
const expanded=ref(false)
function togglePlayer(){
  expanded.value=!expanded.value
  window.scrollTo(0,0)
}
const query=ref(''), showQueue=ref(false)
const settings=ref<InstanceType<typeof OnlineSettings>>()
const audio=ref<HTMLAudioElement>()
const library=connect()
const queue=shallowRef<QueueItem[]>([])
const modes={order:'顺序播放',list:'列表循环',one:'单曲循环',shuffle:'随机播放'}
const mode=ref<keyof typeof modes>('order')
const shuffle=reactive(new Shuffle())
const elapsed=ref(0), duration=ref(0)
const notice=ref(''), retryMessage=ref('')
let dismiss:number
const index=ref(-1), playing=ref(false)
const current=computed(()=>queue.value[index.value])
// Keep manual lyric selections when collapsing. Never request lyrics for an unseen song.
const viewed=shallowRef<QueueItem>()
const cachedLyric=ref<string>()
const cacheScope=onlineScope(account.scope)
const prefsKey='yitai-online-prefs:'+account.scope
const prefs=read<{fallback:boolean,size:number}>(prefsKey)
const fallback=ref(prefs.fallback!==false)
const size=ref(prefs.size===120 || prefs.size===140 ? prefs.size : 100)
watch([fallback,size],()=>store(prefsKey,{fallback:fallback.value,size:size.value}))
const rendition=ref(0), loadingLyrics=ref(false)
let lyricSlot:Slot|undefined, selectedLyric:string|undefined
let download:AbortController|undefined, objectURL:string|undefined
function releaseMedia(){
  download?.abort()
  if(objectURL)URL.revokeObjectURL(objectURL)
  objectURL=undefined
}
function selectLyrics(text:string){
  selectedLyric=text
  rememberLyrics(lyricSlot,text)
}
watch([expanded,current],()=>{
  if(expanded.value)viewed.value=current.value
  else if(current.value!==viewed.value)viewed.value=undefined
})
const failedIndex=ref(-1)
const problem=ref(''), warning=ref(''), resolving=ref(false)
const key='yitai-online:'+account.scope
let position=0
let task:AbortController|undefined

// Session-only queue. Re-read the source by ID when playing, never persist its script or URL.
function save(){
  if(audio.value?.readyState)position=audio.value.currentTime
  try{
    if(!queue.value.length)sessionStorage.removeItem(key)
    else sessionStorage.setItem(key,JSON.stringify({songs:queue.value,index:index.value,position,mode:mode.value}))
  }catch{warning.value='浏览器未能保存本次在线队列。'}
}
try{
  const saved=JSON.parse(sessionStorage.getItem(key)||'null')
  if(Array.isArray(saved?.songs) && saved.songs.every(isQueueItem)){
    queue.value=saved.songs
    index.value=Number.isInteger(saved.index)&&saved.songs[saved.index]?saved.index:-1
    if(Number.isFinite(saved.position)&&saved.position>0)position=elapsed.value=saved.position
    if(Object.hasOwn(modes,saved.mode))mode.value=saved.mode
    shuffle.reset(queue.value.length,index.value)
  }
}catch{warning.value='上次在线队列无法恢复。'}

// The player may advance while the server is still saving the previous song.
const saving=ref(false)
const saveStatus=ref('')
async function saveToVPS(){
  const song=current.value
  let address=audio.value?.src
  if(!account.admin || resolving.value || saving.value || !song || !('online' in song) || !address)return
  saving.value=true
  saveStatus.value='正在保存「'+song.title+'」…'
  try{
    let lyric=selectedLyric
    if(address.startsWith('blob:')){
      const fresh=await resolve(song,new AbortController().signal)
      address=fresh.url
      lyric ??= fresh.lyric
    }
    const result=await api<{path:string,lyricPath?:string,scanStarted:boolean}>('saveMusic',{
      address,lyric:lyric?.trim()?lyric:undefined,title:song.title,artist:song.artist,quality:song.online.track.quality
    })
    saveStatus.value='已保存至 '+result.path+(result.lyricPath?'，含歌词':'，仅音频')+(result.scanStarted?'，已提交曲库扫描。':'，请在曲库管理中重新扫描。')
  }catch(error){
    const reason=error instanceof Error && !(error instanceof TypeError || error instanceof SyntaxError || error instanceof DOMException)
      ? error.message : '无法确认保存结果，请检查曲库后再试。'
    saveStatus.value='「'+song.title+'」'+reason
  }finally{saving.value=false}
}
function cancel(){
  task?.abort()
  task=undefined
  retryMessage.value=notice.value=''
  resolving.value=false
  failedIndex.value=-1
  problem.value=''
}
async function resolve(song:OnlineSong,signal:AbortSignal){
  const {track,shared}=song.online
  const script=await scriptFor(song,signal)
  const {url,lyric}=await runLX(script,track,signal,shared ? account.scope : undefined,false,'musicUrl',shared ? song.online.sourceId : undefined)
  const target=new URL(url!)
  if(target.username || target.password || target.hostname.replace(/\.$/,'')===location.hostname.replace(/\.$/,''))throw Error('音源返回的播放地址不可用')
  // Upgrade before assigning audio.src or starting a separate cache read.
  const kugou=track.source==='kg' && target.hostname.endsWith('.kugou.com') && !target.port
  if(target.protocol==='http:' && (kugou || (track.source==='wy' && target.hostname.endsWith('.music.126.net'))))target.protocol='https:'
  const native=(kugou || track.source==='kw'||track.source==='wy') && target.protocol==='https:' && await anonymousAudioWorker()
  signal.throwIfAborted()
  return {url:target.href,anonymous:!native,lyric}
}
async function play(songs:QueueItem[],i:number,from=0,advance=false){
  const original=songs[i]
  if(!original)return
  cancel()
  const previousQueue=queue.value
  const controller=task=new AbortController()
  const {signal}=controller
  const el=audio.value!
  let installed=false, retries=0
  resolving.value=true
  async function attempt(song:QueueItem,refresh=false):Promise<void>{
    const cached='online' in song ? await openTrack(cacheScope,song) : undefined
    signal.throwIfAborted()
    const hit=refresh ? undefined : cached?.audio?.entry
    const media='vps' in song
      ? {url:library.stream(song.id,false),anonymous:false,lyric:undefined}
      : hit ? {url:URL.createObjectURL(hit.blob),anonymous:false,lyric:undefined}
      : await resolve(song,signal)
    signal.throwIfAborted()
    if(!installed){
      // Removal cancels playback. Keep appends made while resolving.
      if(previousQueue!==queue.value)songs=[...songs,...queue.value.slice(previousQueue.length)]
      queue.value=songs
      index.value=i
      if(!advance)shuffle.reset(songs.length,i)
      installed=true
    }
    if(queue.value[i]!==song)queue.value=queue.value.map((item,n)=>n===i?song:item)
    releaseMedia()
    if(hit)objectURL=media.url
    loadingLyrics.value=false
    rendition.value++
    lyricSlot=cached?.words
    selectedLyric=cachedLyric.value=cached?.lyric || media.lyric
    position=elapsed.value=from
    duration.value=song.duration
    if(media.anonymous)el.crossOrigin='anonymous'
    else el.removeAttribute('crossorigin')
    el.src=media.url
    const stop=()=>el.pause()
    signal.addEventListener('abort',stop,{once:true})
    try{
      await el.play()
      signal.throwIfAborted()
      if(hit && cached?.audio)void touch(cached.audio)
      else if(cached?.audio){
        download=new AbortController()
        void rememberAudio(cached.audio,media.url,download.signal)
      }
      if(!cached?.lyric && media.lyric && selectedLyric===media.lyric)rememberLyrics(lyricSlot,media.lyric)
    }catch(error){
      if(!hit || !cached?.audio || interrupted(error))throw error
      await discard(cached.audio)
      signal.throwIfAborted()
      return attempt(song,true)
    }finally{signal.removeEventListener('abort',stop)}
  }
  function interrupted(error:unknown){
    return signal.aborted || (error instanceof DOMException &&
      (error.name==='NotAllowedError'||error.name==='AbortError'))
  }
  async function* choices(){
    yield original
    if('vps' in original || !fallback.value)return
    try{yield* alternatives(original,signal)}
    catch{signal.throwIfAborted()} // Keep the original playback error if discovery fails.
  }
  try{
    let last:unknown
    for await(const song of choices()){
      signal.throwIfAborted()
      const label='online' in song ? originLabel(song)+' · '+song.online.track.quality : ''
      if(song!==original){
        retries++
        retryMessage.value='正在尝试 '+label+'（'+retries+'/'+retryLimit+'）'
      }
      try{
        await attempt(song)
        if(retries)notify('已切换至 '+label)
        return
      }catch(error){
        if(interrupted(error) || retries===retryLimit)throw error
        if(!fallback.value)throw error
        last=error
        retryMessage.value='正在查找同一版本…'
      }
    }
    throw last
  }catch(error){
    if(!signal.aborted){
      if(installed){
        mediaFailed(error)
        // A failed candidate must not become the next manual retry or save target.
        if(queue.value[i]!==original && !interrupted(error)){
          queue.value=queue.value.map((item,n)=>n===i?original:item)
          cachedLyric.value=undefined
          releaseMedia()
          el.removeAttribute('src')
          el.load()
          duration.value=original.duration
        }
      }
      else{
        if(songs===previousQueue && i!==index.value)failedIndex.value=i
        problem.value=error instanceof Error ? error.message : '歌曲播放失败'
      }
      if(retries && !interrupted(error))problem.value='换源 '+retries+' 次仍未能播放。'+problem.value
    }
  }finally{
    if(task===controller){task=undefined;resolving.value=false;retryMessage.value=''}
  }
}
function mediaFailed(error?:unknown){
  const el=audio.value, song=current.value
  if(!el?.src || !song)return
  playing.value=false
  if(error instanceof DOMException && error.name==='NotAllowedError'){
    problem.value='浏览器暂停了自动播放，请点击播放。'
    return
  }
  const code=el.error?.code
  const label='online' in song ? originLabel(song)+' · '+song.online.track.quality : '私人曲库'
  const reason=code===2 ? '网络中断，请重试。'
    : code===3 ? '音频解码失败，请换个音质或版本。'
    : 'online' in song && ['kw','wy'].includes(song.online.track.source) && el.crossOrigin==='anonymous' && el.src.startsWith('https:')
      ? '音频组件未接管页面，请普通刷新后重试。'
    : 'online' in song ? '无法加载音频，请换个音质或版本。' : '无法加载音频，请检查曲库文件。'
  problem.value=label+' · '+reason
  failedIndex.value=index.value
}
function loaded(){
  const el=audio.value!
  if(Number.isFinite(el.duration))duration.value=el.duration
  if(position>0 && position<el.duration)el.currentTime=position
  position=0
}
function resume(){
  const el=audio.value!
  if(!el.src || el.error)void play(queue.value,index.value<0?0:index.value,position||elapsed.value)
  else {
    const src=el.src
    problem.value=''
    void el.play().catch(error=>{if(el.src===src)mediaFailed(error)})
  }
}
function add(song:QueueItem){
  queue.value=[...queue.value,song]
  shuffle.append(queue.value.length-1)
  notify('已加入队列 · '+song.title)
}
function notify(message:string){
  notice.value=message
  clearTimeout(dismiss)
  dismiss=window.setTimeout(()=>{notice.value=''},1800)
}
function remove(i:number){
  cancel()
  queue.value=queue.value.filter((_,n)=>n!==i)
  shuffle.remove(i)
  if(i<index.value)index.value--
  else if(i===index.value){
    audio.value!.pause()
    playing.value=false
    if(!queue.value[i])expanded.value=false
    releaseMedia()
    audio.value!.removeAttribute('src')
    audio.value!.load()
    position=duration.value=elapsed.value=0
    index.value=-1
    if(queue.value[i])void play(queue.value,i)
  }
  save()
}
function canSkip(action:'previous'|'next'){
  if(index.value<0)return false
  if(mode.value==='shuffle')return action==='next'||shuffle.canGoBack
  return destination(mode.value,queue.value.length,index.value,action)>=0
}
function skip(action:Action){
  if(index.value<0)return
  const i=mode.value==='shuffle'
    ? action==='previous'?shuffle.previous(index.value):shuffle.next(queue.value,index.value)
    : destination(mode.value,queue.value.length,index.value,action)
  if(i===index.value && audio.value && !audio.value.error){
    audio.value.currentTime=0
    resume()
  }else if(i>=0)void play(queue.value,i,0,true)
}
useMediaSession({audio,current,playing,play:resume,skip,canSkip})
function pauseAndSave(){
  cancel()
  audio.value?.pause()
  save()
}
function leave(){
  resetBrowse(false)
  pauseAndSave()
  releaseMedia()
  location.replace('/')
}
async function signedOut(){
  pauseAndSave()
  releaseMedia()
  tabs?.postMessage(null)
  await clearAccountMedia(account.scope)
  location.replace('/')
}
async function logout(){
  try{await api('logout');await signedOut()}
  catch{window.alert('未能退出，请检查连接后重试。')}
}
function shown(event:PageTransitionEvent){
  if(event.persisted)location.reload()
}
const tabs=typeof BroadcastChannel==='undefined'?null:new BroadcastChannel('yitai-account')
if(tabs)tabs.onmessage=e=>{if(e.data!==account.scope)leave()}
window.addEventListener('pagehide',pauseAndSave)
window.addEventListener('pageshow',shown)
window.addEventListener('sessionexpired',leave)
onUnmounted(()=>{
  releaseMedia()
  cancel()
  clearTimeout(dismiss)
  tabs?.close()
  window.removeEventListener('pagehide',pauseAndSave)
  window.removeEventListener('pageshow',shown)
  window.removeEventListener('sessionexpired',leave)
})
</script>

<template>
  <header>
    <div class="brand"><img src="/icon.svg?v=2" alt="" width="36" height="36">一台音乐</div>
    <form v-if="!showQueue && !expanded" class="search" @submit.prevent="catalog?.search()">
      <input type="search" v-model="query" aria-label="搜索在线音乐" placeholder="搜索歌曲、歌手或歌单">
      <button aria-label="搜索"><Search/></button>
    </form>
    <div class="account-tools">
      <ModeSwitch online @leave="pauseAndSave"/>
      <OnlineSettings ref="settings" :account="account" @refresh="catalog?.refresh()" @stop="download?.abort()" @logout="logout" @changed="signedOut">
        <label>播放方式<select v-model="mode" @change="shuffle.reset(queue.length,index)">
          <option v-for="(name,key) in modes" :key="key" :value="key">{{name}}</option>
        </select></label>
        <label v-if="catalog?.choices.length">点播音质<select v-model="catalog.preferred">
          <option :value="undefined">自动音质</option>
          <option v-for="quality in catalog.choices" :key="quality" :value="quality">{{quality}}</option>
        </select></label>
        <label>起播失败时自动换源<input type="checkbox" v-model="fallback"></label>
        <label>歌词字号<select v-model="size">
          <option :value="100">标准</option><option :value="120">大</option><option :value="140">特大</option>
        </select></label>
      </OnlineSettings>
      <button aria-label="退出登录" title="退出登录" @click="logout"><LogOut/></button>
    </div>
  </header>
  <main class="collection" :style="{'--lyric-scale':size/100}">
    <NowPlaying v-if="viewed" v-show="expanded" :key="rendition" :cached-lyric="cachedLyric" :song="viewed" :seconds="elapsed"
      @loading="loadingLyrics=$event" @words="selectLyrics" @close="expanded=false" @seek="time=>{if(audio?.src)audio.currentTime=time}">
      <template v-if="account.admin && 'online' in viewed">
        <button class="save-vps" :disabled="saving||resolving||loadingLyrics||!audio?.src" @click="saveToVPS">
          <Download/>{{loadingLyrics?'正在匹配歌词…':'保存到 VPS'}}
        </button>
        <small class="save-hint">{{audio?.src?'仅保存有权留存的音频及歌词，所有曲库用户可见':'请先播放歌曲'}}</small>
      </template>
    </NowPlaying>
    <OnlineCatalog ref="catalog" v-model="query" v-show="!showQueue && !expanded"
      @play="play" @add="add" @settings="settings?.sources()"/>
    <template v-if="showQueue && !expanded">
      <button @click="showQueue=false"><ArrowLeft/>返回搜索</button>
      <h2>播放队列 · {{queue.length}}</h2>
      <p v-if="!queue.length">队列为空。搜索后点击歌曲旁的加号加入队列。</p>
      <div class="entry-line" v-for="(song,i) in queue" :key="i" :class="{selected:i===index}">
        <button class="track-name" @click="play(queue,i)">
          <small>{{i+1}}</small><span>{{song.title}} · {{song.artist}}</span>
          <small>{{originLabel(song)}}</small>
        </button>
        <button aria-label="移出队列" @click="remove(i)"><X/></button>
      </div>
    </template>
    <div class="save-status" role="status" v-if="saveStatus">
      <span>{{saveStatus}}</span><button v-if="!saving" aria-label="关闭保存提示" @click="saveStatus=''"><X/></button>
    </div>
    <p role="status" v-if="warning">{{warning}}</p>
  </main>
  <footer aria-label="在线播放器">
    <div v-if="problem||resolving||notice" class="recovery" role="status">
      {{problem||(resolving?retryMessage||'正在获取播放地址…':notice)}}
      <button v-if="failedIndex>=0 && queue[failedIndex+1]" @click="play(queue,failedIndex+1)">跳过</button>
      <button v-if="problem||resolving" @click="cancel">{{resolving?'取消':'关闭'}}</button>
    </div>
    <button title="播放页与歌词" class="title-box" :disabled="!current" :aria-expanded="expanded" :aria-label="expanded?'返回列表':'展开播放页与歌词'" @click="togglePlayer">
      <strong v-if="current" class="lyric-link"><ChevronUp/>{{expanded?'收起':'歌词'}}</strong>
      <span>
      <strong>{{current?.title||'在线音乐'}}</strong>
      <small v-if="current">{{clock(elapsed)}} / {{clock(duration||current.duration)}} · {{originLabel(current)}} · {{current.artist}}</small>
      </span>
    </button>
    <div class="controls">
      <button aria-label="上一首" :disabled="!canSkip('previous')" @click="skip('previous')"><SkipBack/></button>
      <button class="play" :aria-label="playing?'暂停':'播放'" :disabled="!queue.length" @click="playing?audio?.pause():resume()">
        <Pause v-if="playing"/><Play v-else/>
      </button>
      <button aria-label="下一首" :disabled="!canSkip('next')" @click="skip('next')"><SkipForward/></button>
    </div>
    <select aria-label="播放模式" v-model="mode" @change="shuffle.reset(queue.length,index)">
      <option v-for="(name,key) in modes" :key="key" :value="key">{{name}}</option>
    </select>
    <Volume :audio="audio" :expanded="false"/>
    <button :aria-label="'播放队列 ('+queue.length+')'" :aria-pressed="showQueue" @click="if(expanded){expanded=false;showQueue=true}else showQueue=!showQueue"><ListMusic/>{{queue.length}}</button>
    <input type="range" aria-label="播放进度" min="0" :max="duration||current?.duration||0" :value="elapsed" step="0.1"
      :disabled="!audio?.src" @input="audio!.currentTime=Number(($event.target as HTMLInputElement).value)">
    <audio ref="audio" @playing="playing=true" @pause="playing=false" @timeupdate="elapsed=audio!.currentTime"
      @loadedmetadata="loaded" @ended="!resolving && skip('ended')"
      @error="!resolving && audio?.error && mediaFailed()"/>
  </footer>
</template>

<style>
html.online-mode{--blue:#7133bf;--tint:#f1e9fe;--muted:#716380;--line:#e9dff3;--canvas:#f7f3fb;color:#271a39;background:radial-gradient(ellipse at 80% 8%,#ebdefc,transparent 53%),linear-gradient(160deg,#f5f0ff,#fbf8ff 70%);background-attachment:fixed;min-height:100%}
.online-mode header,.online-mode footer{background:#fffdff}
.online-mode .brand img{filter:hue-rotate(42deg)}
.online-mode .search input[type=search]{background:#f5effb}
.online-mode .play,.online-mode .primary{background:linear-gradient(125deg,#692dc9,#a038c3);box-shadow:0 5px 14px #702eae29}
.online-mode dialog label select{border:none;background:var(--tint);padding:9px;border-radius:10px;color:inherit;font:inherit;min-width:110px}
.online-mode dialog input[type=checkbox]{width:20px;height:20px;accent-color:var(--blue)}
</style>

<style scoped>
footer{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr) auto auto;gap:18px}
footer select{justify-self:end;border:0;background:transparent;font:inherit;max-width:100%}
.play{padding:0;width:46px;height:46px}
input[type=range]{position:absolute;left:0;top:-10px;width:100%;height:20px;margin:0;accent-color:var(--blue)}
.save-vps{background:var(--blue);color:white;padding:0 16px;border-radius:24px;margin:12px auto 6px}
.save-vps:hover{background:#592898}
.save-hint{font-size:12px;color:#515d7c}
.save-status{position:fixed;bottom:150px;left:50%;transform:translateX(-50%);max-width:90vw;width:max-content;display:flex;align-items:center;gap:6px;z-index:5;padding:7px 8px 7px 18px;border-radius:16px;background:#182336;color:white;font-size:14px;overflow-wrap:anywhere}
.save-status button{color:white}
@media(max-width:700px){.save-vps{margin:4px 0;font-size:13px;min-height:36px}.save-hint{line-height:1.35}}
.entry-line,.track-name{display:flex;align-items:center;gap:10px}
.entry-line{padding:6px 10px;background:white;border-bottom:1px solid var(--line)}
.selected{color:var(--blue);background:var(--tint)}
.track-name,.track-name span,.title-box{flex:1;min-width:0;text-align:left}
.track-name span,.title-box strong,.title-box small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.title-box{justify-content:flex-start;gap:5px}
.title-box span{min-width:0}
.title-box .lyric-link{display:flex;flex-direction:column;align-items:center;flex:none;font-size:12px;color:var(--blue);margin-right:5px}
.title-box svg{flex:none;height:16px}
.title-box[aria-expanded=true] svg{transform:rotate(180deg)}
@media(max-width:760px){
  footer :deep(.volume){display:none}
  footer{grid-template-columns:minmax(0,1fr) auto auto;gap:0 6px;padding-block:14px 8px}
  .title-box{grid-column:1/3}
  footer select{grid-column:1;grid-row:2;font-size:13px;justify-self:start}
  .controls{grid-row:2;grid-column:2/4}
  footer button[aria-pressed]{grid-column:3;grid-row:1}
}
</style>

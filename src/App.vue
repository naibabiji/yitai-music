<script setup lang="ts">
import { computed, nextTick, onUnmounted, reactive, ref, watch } from 'vue'
import mediaWorkerURL from './mediaWorker.ts?worker&url'
import { monitorMedia, registerMedia, warmNext } from './mediaClient'
import { clearAccountMedia } from './mediaStore'
import SongPager from './SongPager.vue'
import LibraryTools from './LibraryTools.vue'
import { FolderCog, ListStart, AudioLines, ArrowRight, ListMusic, LogOut, LoaderCircle, Pause, Play, Search, SkipBack, SkipForward, Library, Plus, X, Clock3, ChevronDown, ChevronUp, ListOrdered, Repeat, Repeat1, Shuffle as ShuffleIcon, Heart } from '@lucide/vue'
import { destination, Shuffle, type Action, type Mode } from './playback'
import FavoriteButton from './FavoriteButton.vue'
import LyricsPanel from './LyricsPanel.vue'
import ModeSwitch from './ModeSwitch.vue'
import Settings from './Settings.vue'
import Volume from './Volume.vue'
import { useFavorites } from './favorites'
import { useMediaSession } from './mediaSession'
import { useRecovery } from './recovery'
import { useCatalog } from './catalog'
import PlaylistEditor from './PlaylistEditor.vue'
import { ListPlus } from '@lucide/vue'
import CatalogHeader from './CatalogHeader.vue'
import Cover from './Cover.vue'
import { read, store, playbackRecord, restorePlayback } from './profile'
import { resetBrowse } from './browseCache'
import { api, bindAccount, type Account, connect, type Category, type Song } from './api'

const username = ref(''), password = ref(''), logged = ref(false)
const query = ref(''), busy = ref(false), message = ref('')
const client = connect()
const account = ref<Account>()
const remember = ref(true), checking = ref(true), restoring = ref(false)
const theme=ref('light')
watch(theme,value=>document.documentElement.dataset.theme=value)
const rate = ref(1)
const profileWarning = ref('')
let prefix = ''
function save(key:string, value:unknown) {
  if (prefix && !restoring.value && !store(prefix+key,value)) profileWarning.value='浏览器未能保存偏好或队列。'
}
let record:ReturnType<typeof playbackRecord> | undefined
function checkpoint() {
  return current.value ? {index:index.value,id:current.value.id,time:elapsed.value} : {}
}
function saveProgress() {
  if (!restoring.value) record?.progress(checkpoint())
}
function queueEdited() {
  restoring.value=false
  record?.replace(queue.value.map(song=>song.id),checkpoint())
}
function saveSettings(){
  if (!audio.value) return
  save('settings',{theme:theme.value,rate:rate.value,mode:mode.value,compact:compact.value,keys:keys.value,size:lyricSize.value,
    volume:audio.value.volume,muted:audio.value.muted})
}
async function enter(user:Account) {
  await bindAccount(user)
  await registerMedia(mediaWorkerURL)
  account.value=user
  username.value=user.username
  prefix='yitai:'+user.id+':'
  logged.value=true
  password.value=''
  restoring.value=true
  checking.value=false
  const prefs=read<{theme:string,mode:keyof typeof modes,rate:number,size:number,keys:boolean,compact:boolean,volume:number,muted:boolean}>(prefix+'settings')
  const saved=record=playbackRecord(prefix,()=>{profileWarning.value='浏览器未能保存队列或进度。'})
  if (prefs.mode && Object.hasOwn(modes,prefs.mode)) mode.value=prefs.mode
  theme.value=prefs.theme==='dark'?'dark':'light'
  keys.value=prefs.keys!==false
  compact.value=prefs.compact===true
  if (prefs.size && [100,120,140].includes(prefs.size)) lyricSize.value=prefs.size
  if (prefs.rate && [0.5,0.75,1,1.25,1.5,2].includes(prefs.rate)) rate.value=prefs.rate
  if(user.permissions?.favorites!==false) void refresh()
  const loadingPage=browse()
  await nextTick()
  const el=audio.value!
  el.defaultPlaybackRate=el.playbackRate=rate.value
  el.muted=prefs.muted===true
  if (typeof prefs.volume==='number' && prefs.volume>=0 && prefs.volume<=1) {
    try {el.volume=prefs.volume} catch { /* Device controls the volume. */ }
  }
  try {
    if (!saved.ids.length) return
    await loadingPage
    if (!restoring.value || !logged.value) return
    const result=await restorePlayback(saved.ids,saved.last,page.value.songs,client.song)
    if (!restoring.value || !logged.value) return
    queue.value=result.songs
    index.value=result.position
    if (mode.value==='shuffle') shuffle.reset(queue.value.length,index.value)
    if (current.value) {
      el.preload='metadata'
      loadSource(current.value,result.time)
    }
    saved.restored(result.songs,checkpoint())
  } catch {
    if (restoring.value) profileWarning.value='上次队列暂时无法恢复，请检查网络后刷新。'
  } finally {
    restoring.value=false
  }
}
const catalog = useCatalog(() => client)
const { page, list, loading: browsing, error: catalogError } = catalog
const queue = ref<Song[]>([])
const view = ref<'library' | 'favorites' | 'queue'>('library')
function openOnline(){
  audio.value?.pause()
  saveProgress()
}
const editor=ref<{action:string,song?:Song}>()
async function playlistSaved(id?:string) {
  const previous=page.value.playlist
  const action=editor.value?.action
  editor.value=undefined
  notice.value=action==='add'||action==='pick'?'已添加到歌单':action==='delete'?'已删除歌单':'歌单已保存'
  clearTimeout(dismiss)
  dismiss=window.setTimeout(()=>notice.value='',2500)
  if (view.value!=='library'||page.value.category!=='playlist') return
  query.value=''
  await catalog.root('playlist','')
  if (previous && (id || action==='add') && page.value.category==='playlist' && !page.value.playlist) {
    const playlist=page.value.playlists.find(item=>item.id===previous.id)
    if (playlist) await catalog.detail({playlist})
  }
}
const showTracks = computed(() => view.value !== 'library' || list.value === 'song' || list.value === 'folder')
const route=ref(location.hash)
const managing=computed(()=>account.value?.admin && route.value==='#/manage')
const managerOpened=ref(false)
watch(managing,active=>{ if(active)managerOpened.value=true })
function syncRoute(){route.value=location.hash}
window.addEventListener('hashchange',syncRoute)
onUnmounted(()=>window.removeEventListener('hashchange',syncRoute))
function openManager(){
  if (!account.value?.admin)return
  history.pushState({manager:true},'', '#/manage')
  syncRoute()
}
function returnToPlayer(){
  if(history.state?.manager)history.back()
  else {history.replaceState(null,'',location.pathname+location.search);syncRoute()}
}
async function refreshAfterEdit(){
  if (view.value==='favorites') return showFavorites()
  if (view.value!=='library'||page.value.album||page.value.artist||page.value.playlist)return
  const y=window.scrollY
  await catalog.root(page.value.category,page.value.query)
  await nextTick()
  window.scrollTo(0,y)
}
const showingQueue = computed(() => view.value === 'queue')
const { songs: favorites, ids, loading, pending, ready, error: favoriteError,
  refresh, toggle: favorite } = useFavorites(() => client)
const rows = computed<Song[]>(() => showingQueue.value ? queue.value :
  view.value === 'favorites' ? favorites.value : page.value.songs)

const allSongs=computed(()=>view.value==='library' && page.value.category==='song' && !page.value.query)
const perPage=ref(100),songPage=ref(1),queuePage=ref(1)
const paged=computed(()=>allSongs.value || showingQueue.value)
const currentPage=computed(()=>Math.min(showingQueue.value?queuePage.value:songPage.value,Math.max(1,Math.ceil(rows.value.length/perPage.value))))
const offset=computed(()=>paged.value?(currentPage.value-1)*perPage.value:0)
const visibleRows=computed(()=>paged.value?rows.value.slice(offset.value,offset.value+perPage.value):rows.value)
function turn(n:number){
  if(!Number.isInteger(n)||n<1||n>Math.ceil(rows.value.length/perPage.value))return
  if(showingQueue.value)queuePage.value=n
  else songPage.value=n
  window.scrollTo(0,0)
}
function resize(n:number){
  songPage.value=Math.floor((songPage.value-1)*perPage.value/n)+1
  queuePage.value=Math.floor((queuePage.value-1)*perPage.value/n)+1
  perPage.value=n
  window.scrollTo(0,0)
}
let songTop=0
function rememberSongs(){
  if(allSongs.value && !browsing.value)songTop=window.scrollY
}
function showFavorites() {
  rememberSongs()
  view.value = 'favorites'
  query.value = ''
  refresh()
}
async function browse(category: Category = 'song') {
  const returning=!allSongs.value && category==='song' && !query.value.trim()
  rememberSongs()
  view.value = 'library'
  await catalog.root(category, query.value)
  await nextTick()
  if(returning && allSongs.value && !browsing.value)window.scrollTo(0,songTop)
}
function search() {
  return browse(view.value === 'library' ? page.value.category : 'song')
}
function clearSearch(event: Event) {
  if (!(event.target as HTMLInputElement).value && page.value.query && view.value === 'library') {
    query.value = ''
    search()
  }
}

async function login() {
  busy.value = true
  message.value = ''
  try {
    const user=await api<Account>('login',{username:username.value,password:password.value,remember:remember.value})
    tabs?.postMessage(user.scope)
    await enter(user)
  } catch (error) {
    message.value = error instanceof Error ? error.message : '登录失败，请检查服务连接。'
  } finally {
    busy.value = false
  }
}

const audio = ref<HTMLAudioElement>()
const index = ref(-1), playing = ref(false), elapsed = ref(0), duration = ref(0)
const current = computed(() => queue.value[index.value])
const activeRow = computed(() => {
  if (!current.value) return -1
  if (showingQueue.value || rows.value[index.value]?.id === current.value.id) return index.value
  return rows.value.findIndex(item => item.id === current.value.id)
})
const recovery = useRecovery()
const { failed: playbackError, buffering, stalled, status } = recovery
let resumeAt = 0
const modes = {
  order: { label: '顺序播放', icon: ListOrdered },
  list: { label: '列表循环', icon: Repeat },
  one: { label: '单曲循环', icon: Repeat1 },
  shuffle: { label: '随机播放', icon: ShuffleIcon },
}
const mode = ref<Mode | 'shuffle'>('order')
const compact = ref(false), keys = ref(true), lyricSize = ref(100), sleep = ref(0)
function cancelTrackTimer() {
  if (sleep.value === -1) sleep.value = 0
}
function keyboard(event: KeyboardEvent) {
  if (managing.value || !logged.value || !keys.value || event.defaultPrevented || event.isComposing ||
      event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]')) return
  if ((event.target as HTMLElement)?.closest?.('input,select,textarea,button,[contenteditable]')) return
  if (event.key === ' ') {
    event.preventDefault()
    if (!event.repeat) toggle()
  } else if (current.value && ['ArrowLeft','ArrowRight'].includes(event.key)) {
    event.preventDefault()
    const forward = event.key === 'ArrowRight'
    if (event.shiftKey) {
      if (!event.repeat) advance(forward ? 'next' : 'previous')
    } else seekTo(elapsed.value + (forward ? 5 : -5))
  }
}
window.addEventListener('keydown', keyboard)
onUnmounted(() => window.removeEventListener('keydown',keyboard))
const shuffle = reactive(new Shuffle())
watch(mode, value => shuffle.reset(value === 'shuffle' ? queue.value.length : 0, index.value))

function canSkip(action: 'previous' | 'next') {
  if (!current.value) return false
  if (mode.value === 'shuffle') return action === 'next' || shuffle.canGoBack
  return destination(mode.value, queue.value.length, index.value, action) >= 0
}
function advance(action: Action) {
  if (action === 'ended') {
    playing.value = false
    if (sleep.value === -1) {
      cancelTrackTimer()
      return
    }
  }
  if (!current.value) return
  const target = mode.value !== 'shuffle'
    ? destination(mode.value, queue.value.length, index.value, action)
    : action === 'previous' ? shuffle.previous(index.value) : shuffle.next(queue.value, index.value)
  if (target < 0) return
  cancelTrackTimer()
  if (target === index.value && !playbackError.value && !stalled.value) {
    audio.value!.currentTime = 0
    resume()
  } else start(target)
}

function clock(value: number) {
  const n = Math.floor(value || 0)
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0')
}
function start(i: number, position = 0) {
  const song = queue.value[i]
  if (!song) return
  index.value = i
  loadSource(song,position)
  resume()
}
let warming:AbortController|undefined
let warmed=''
function stopWarm(){
  warming?.abort()
  warmed=''
}
function preloadNext(){
  if(!playing.value || sleep.value===-1 || !duration.value || elapsed.value<duration.value*0.6 || !account.value) return
  const next=mode.value==='shuffle' ? shuffle.peek(queue.value,index.value)
    : destination(mode.value,queue.value.length,index.value,'ended')
  const id=queue.value[next]?.id
  if(!id || id===current.value?.id || id===warmed) return
  stopWarm()
  warmed=id
  warming=new AbortController()
  void warmNext(client.stream(id),warming.signal).catch(()=>{})
}
const buffered = ref<{left:string,width:string}[]>([])
function syncBuffer() {
  const ranges = audio.value!.buffered
  const total = duration.value
  if (!total || !Number.isFinite(total)) {
    buffered.value = []
    return
  }
  buffered.value = Array.from({length:ranges.length}, (_, i) => ({
    left: ranges.start(i) / total * 100 + '%',
    width: (ranges.end(i) - ranges.start(i)) / total * 100 + '%'
  }))
}
function loadSource(song:Song,position:number) {
  stopWarm()
  audio.value!.playbackRate = audio.value!.defaultPlaybackRate
  resumeAt = elapsed.value = position
  duration.value = song.duration
  playing.value = false
  recovery.reset()
  buffered.value = []
  audio.value!.src = client.stream(song.id)
}
function syncDuration() {
  const el = audio.value!
  // Mobile browsers can report a temporary zero during metadata preload.
  // Keep the library duration and pending seek until the media is ready.
  if (el.readyState < 1) return
  const known = Number.isFinite(el.duration) && el.duration > 0
  if (known) duration.value = el.duration
  if (!resumeAt) return
  if (known && resumeAt >= el.duration) {
    elapsed.value = el.currentTime
  } else {
    // Some streams become seekable before a finite duration is available.
    if (!known && !el.seekable.length) return
    el.currentTime = resumeAt
  }
  resumeAt = 0
}
function metadataLoaded() {
  syncDuration()
  syncBuffer()
}
function updateTime() {
  const el = audio.value!
  if (resumeAt || el.duration !== duration.value) syncDuration()
  if (!el.error && !playbackError.value && !resumeAt && el.readyState >= 1) {
    elapsed.value = el.currentTime
    preloadNext()
  }
}
function failed() {
  if (!current.value) return
  playing.value = false
  recovery.fail()
}
function retry() {
  const el = audio.value!
  const position = resumeAt || el.currentTime || elapsed.value
  start(index.value, position < duration.value ? position : 0)
}
async function resume(explicit=false) {
  const el = audio.value!
  const source = el.src
  if (el.paused) recovery.waiting()
  try {
    await el.play()
    if (explicit && el.src===source) record?.progress(checkpoint(),true)
  } catch (error) {
    if (el.src !== source) return
    if (error instanceof DOMException && error.name === 'AbortError') return
    failed()
  }
}
function toggle() {
  if (!current.value && queue.value.length) begin()
  else if (!current.value) select()
  else if (playbackError.value) retry()
  else if (playing.value || buffering.value) audio.value!.pause()
  else resume(true)
}
function begin(i?: number) {
  cancelTrackTimer()
  if (mode.value === 'shuffle') {
    shuffle.reset(queue.value.length, i ?? -1)
    if (i === undefined) i = shuffle.next(queue.value, -1)
  }
  start(i ?? 0)
}
function clickTrack(event:MouseEvent,i:number) {
  // Keep the first click immediate. Keyboard activation has detail 0.
  if (event.detail > 1 && index.value === i && current.value?.id === rows.value[i]?.id) return
  if (showingQueue.value && index.value === i) toggle()
  else select(i)
}
function select(i?: number) {
  if (!rows.value[i ?? 0]) return
  if (!showingQueue.value) {
    queue.value = rows.value.slice()
  }
  begin(i)
  queueEdited()
}
function remove(i: number) {
  const [removed] = queue.value.splice(i, 1)
  if (mode.value === 'shuffle') shuffle.remove(i)
  if (i < index.value) index.value--
  else if (i === index.value) {
    cancelTrackTimer()
    const next = mode.value === 'shuffle' && queue.value.length
      ? shuffle.next(queue.value, -1, removed.id) : i
    if (!queue.value[next]) {
      audio.value!.removeAttribute('src')
      audio.value!.load()
      index.value = -1
      duration.value = elapsed.value = 0
      resumeAt = 0
      playing.value = false
      recovery.reset()
    }
    if (queue.value[next]) start(next)
  }
  queueEdited()
}
function seek(event: Event) {
  seekTo(Number((event.target as HTMLInputElement).value))
}
function seekTo(seconds: number) {
  if (!audio.value || playbackError.value || !Number.isFinite(seconds)) return
  const target = Math.max(0, Math.min(seconds, duration.value))
  if (audio.value.readyState < 1 || (!(audio.value.duration > 0) && !audio.value.seekable.length)) {
    resumeAt = elapsed.value = target
    return
  }
  resumeAt = 0
  audio.value.currentTime = target
}
const showLyrics = ref(false)
const expanded = ref(false)
const opener = ref<HTMLButtonElement>()
const closer = ref<HTMLButtonElement>()
async function expand(value: boolean) {
  expanded.value = value
  if (!value) showLyrics.value = false
  await nextTick()
  if (value) closer.value?.focus()
  else opener.value?.focus({ preventScroll: true })
}
async function openQueue() {
  rememberSongs()
  queuePage.value=Math.floor(Math.max(0,index.value)/perPage.value)+1
  view.value = 'queue'
  await expand(false)
  const target = document.querySelector<HTMLElement>('.selected .track, nav .active')
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'center' })
}
const notice = ref('')
let dismiss: number
function enqueue(song: Song, next = false) {
  if (next && current.value) {
    const position = index.value + 1
    queue.value.splice(position, 0, song)
    if (mode.value === 'shuffle') shuffle.insertNext(position)
    notice.value = (mode.value === 'one' ? '已排在当前歌曲之后，单曲循环中' : '下一首播放') + ' · ' + song.title
  } else {
    queue.value.push(song)
    if (mode.value === 'shuffle') shuffle.append(queue.value.length - 1)
    notice.value = '已加入播放队列 · ' + song.title
  }
  queueEdited()
  clearTimeout(dismiss)
  dismiss = window.setTimeout(() => { notice.value = '' }, 1800)
}
useMediaSession({
  current, playing, audio, canSkip, skip: advance,
  play: () => { if (playbackError.value) retry(); else resume(true) },
})
function leave(){
  resetBrowse(false)
  if (!logged.value) return
  saveProgress()
  record=undefined
  prefix=''
  checking.value=true
  logged.value=false
  audio.value?.pause()
  stopWarm()
  void clearAccountMedia(account.value!.scope).then(()=>location.reload())
}
const stopMonitor=monitorMedia(()=>logged.value?audio.value?.src:undefined)
const tabs=typeof BroadcastChannel==='undefined' ? null : new BroadcastChannel('yitai-account')
if (tabs) tabs.onmessage=event=>{
  if (logged.value && event.data!==account.value?.scope) leave()
}
function signedOut() {
  tabs?.postMessage(null)
  leave()
}
async function logout() {
  try { await api('logout');signedOut() }
  catch {window.alert('未能退出，请检查连接后重试。')}
}
watch([theme,rate,mode,compact,keys,lyricSize],saveSettings)
watch(index,saveProgress)
watch(()=>Math.floor(elapsed.value/5),saveProgress)
function pageShown(event:PageTransitionEvent) {
  if (event.persisted && logged.value) {
    resetBrowse()
    api<Account>('session').then(user=>{if(user.scope!==account.value?.scope) leave();else account.value=user}).catch(leave)
  }
}
window.addEventListener('pageshow',pageShown)
window.addEventListener('pagehide',saveProgress)
window.addEventListener('sessionexpired',leave)
onUnmounted(()=>{
  stopMonitor?.()
  tabs?.close()
  window.removeEventListener('pageshow',pageShown)
  window.removeEventListener('pagehide',saveProgress)
  window.removeEventListener('sessionexpired',leave)
})
api<Account>('session').then(enter).catch(()=>{checking.value=false})
</script>

<template>
  <p v-if="checking" role="status">正在连接曲库…</p>
  <main v-else-if="!logged" class="entry">
    <div class="poster" aria-hidden="true">
      <div class="vinyl"></div>
      <div class="sleeve"><span>YITAI<br>MUSIC</span><i></i><small>STEREO　 /　 01</small></div>
    </div>
    <form class="login" @submit.prevent="login">
      <div class="brand"><img src="/icon.svg?v=2" alt="" width="36" height="36">一台音乐</div>
      <h1>登录私人曲库</h1>
      <label>用户名<input v-model="username" autocomplete="username" required></label>
      <label>密码<input v-model="password" type="password" autocomplete="current-password" required></label>
      <label class="remember"><input type="checkbox" v-model="remember">保持登录 30 天</label>
      <p role="alert" v-if="message">{{ message }}</p>
      <button class="primary" :disabled="busy">{{ busy ? '正在连接…' : '登录' }} <ArrowRight/></button>
      <small>共用设备请取消勾选，使用后退出登录。</small>
    </form>
  </main>
  <template v-else>
    <LibraryTools :prefix="prefix" v-if="managerOpened && account?.admin" v-show="managing" :active="!!managing"
      :title="current?.title" :playing="playing" @toggle="toggle" @leave="returnToPlayer" @refresh="refreshAfterEdit"/>
    <header :inert="expanded || managing">
      <div class="brand"><img src="/icon.svg?v=2" alt="" width="36" height="36">一台音乐</div>
      <form class="search" @submit.prevent="search">
        <input type="search" v-model="query" @input="clearSearch" :placeholder="view==='library' && page.category==='playlist' ? '搜索歌单' : view==='library' && page.category==='folder' ? '搜索文件夹或歌曲' : '搜索歌曲、歌手或专辑'" aria-label="搜索曲库">
        <button aria-label="搜索" :disabled="busy"><Search/></button>
      </form>
      <div class="account-tools">
      <ModeSwitch v-if="account?.online" @leave="openOnline"/>
      <Settings @manage="openManager" :audio="audio" :account="account!" v-model:rate="rate" v-model:theme="theme" @account="account=$event" @changed="signedOut" @refresh="query='';browse()" :active="!!current" :modes="modes" v-model:mode="mode"
        v-model:compact="compact" v-model:keys="keys" v-model:size="lyricSize" v-model:sleep="sleep"/>
      <button aria-label="退出登录" title="退出登录" @click="logout"><LogOut/></button></div>
    </header>
    <main class="collection" :class="{compact, suggested:current && !showingQueue}" :inert="expanded || managing">
      <p v-if="profileWarning" role="status">{{ profileWarning }}</p>
      <p v-if="restoring" role="status">正在恢复上次队列…</p>
      <nav>
        <button :class="{active:view==='library'}" :aria-pressed="view==='library'" :disabled="busy" @click="query='';browse()"><Library/>{{account?.online?'曲库首页':'我的曲库'}}</button>
        <button v-if="account?.permissions?.favorites!==false" :class="{active:view==='favorites'}" :aria-pressed="view==='favorites'" @click="showFavorites"><Heart/>我喜欢</button>
        <button :class="{active:showingQueue}" :aria-pressed="showingQueue" @click="view='queue'"><ListMusic/>播放队列 ({{ queue.length }})</button>
        <button class="manage-link" v-if="account?.admin" @click="openManager"><FolderCog/>曲库管理</button>
      </nav>
      <CatalogHeader :playlists="account?.permissions?.playlists" v-if="view==='library'" :page="page" :list="list" :loading="browsing"
        :error="catalogError" :load="client.cover" @refresh="resetBrowse();browse()" @category="browse" @back="catalog.back"
        @album="catalog.detail({album:$event})" @artist="catalog.detail({artist:$event})"
        @playlist="catalog.detail({playlist:$event})" @more="catalog.loadMore"
        @folder="(path,recursive)=>{query='';catalog.folderAt(path,recursive)}">
        <template #manage>
          <button v-if="!page.playlist" class="primary" @click="editor={action:'create'}"><Plus/>新建歌单</button>
          <div class="folder-bar" v-else-if="page.playlist.owner===account?.username && !page.playlist.readonly && !page.playlist.smart">
            <button @click="editor={action:'pick'}"><Plus/>添加歌曲</button>
            <button :disabled="!rows.length || browsing || !!catalogError" @click="editor={action:'order'}">整理歌曲</button>
            <button @click="editor={action:'rename'}">重命名歌单</button>
            <button @click="editor={action:'delete'}">删除歌单</button>
          </div>
          <p v-else>只读歌单</p>
        </template>
        <button class="primary" :disabled="!rows.length" @click="select()"><Play fill="currentColor"/>播放全部</button>
      </CatalogHeader>
      <div v-if="view!=='library' || (rows.length && !page.folder && !page.album && !page.playlist)" class="heading">
        <h1>{{ showingQueue ? '播放队列' : view==='favorites' ? '我喜欢' : page.query ? '搜索结果' : '全部歌曲' }}</h1>
        <button v-if="allSongs" class="random-all" @click="mode='shuffle';select()"><ShuffleIcon/>随机播放</button>
        <button class="primary" :disabled="!rows.length" @click="select()"><Play fill="currentColor"/>{{ page.more && view==='library' ? "播放已加载" : "播放全部" }}</button>
      </div>
      <p class="sync-error" v-if="favoriteError && !expanded" role="alert">{{ favoriteError }}<button @click="refresh">重新同步</button></p>
      <p v-if="showingQueue && !rows.length">队列为空，请从曲库添加歌曲。</p>
      <p v-if="view==='favorites' && !rows.length">{{ loading ? '正在同步…' : ready ? '点击歌曲旁的爱心，将喜欢的歌曲收在这里。' : '' }}</p>
      <template v-if="showTracks && rows.length">
        <SongPager v-if="paged && rows.length>50" :page="currentPage" :total="rows.length" :size="perPage" @turn="turn" @resize="resize"/>
        <p v-else-if="paged" class="song-total">共 {{rows.length}} 首</p>
        <div class="row columns"><span>#</span><span>歌曲</span><span class="album">专辑</span><Clock3 :size="16"/></div>
        <div class="row" v-for="(song,i) in visibleRows" :key="i+'-'+song.id"
          :class="{selected:i+offset===activeRow}">
          <button class="track" @click="clickTrack($event,i+offset)">
            <AudioLines v-if="playing && i+offset===activeRow" class="sound"/>
            <span v-else class="number">{{ String(i+offset+1).padStart(2,'0') }}</span>
            <span class="info"><strong>{{ song.title }}</strong><small>{{ view==='library' && page.folder ? song.path?.slice(page.folder.prefix.length)+' · ' : '' }}{{ song.artist }}</small></span>
            <span class="album">{{ song.album }}</span><span>{{ clock(song.duration) }}</span>
          </button>
          <button v-if="current && !showingQueue" aria-label="下一首播放" title="下一首播放" @click="enqueue(song,true)"><ListStart/></button>
          <button v-if="account?.permissions?.playlists!==false" aria-label="添加到歌单" title="添加到歌单" @click="editor={action:'add',song}"><ListPlus/></button>
          <FavoriteButton v-if="account?.permissions?.favorites!==false" :liked="ids.has(song.id)" :ready="ready" :busy="loading || pending.has(song.id)" @click="favorite(song)"/>
          <button v-if="showingQueue" aria-label="移出队列" title="移出队列" @click="remove(i+offset)"><X/></button>
          <button v-else aria-label="加入队列" title="加入播放队列" @click="enqueue(song)"><Plus/></button>
        </div>
        <SongPager v-if="paged && rows.length>perPage" :page="currentPage" :total="rows.length" :size="perPage" @turn="turn" @resize="resize"/>
        <button v-if="page.more && view==='library' && !catalogError" class="more" :disabled="browsing" @click="catalog.loadMore">{{ browsing ? '加载中…' : '加载更多' }}</button>
      </template>
    </main>
    <div class="notice" v-if="notice && !expanded" role="status">{{ notice }}</div>
    <PlaylistEditor v-if="editor" :action="editor.action" :song="editor.song" :username="account!.username"
      :playlist="editor.action==='add'?undefined:page.playlist" :tracks="page.songs" :client="client"
      @close="editor=undefined" @saved="playlistSaved"/>
    <footer :inert="managing" :class="{ expanded, 'lyrics-open': showLyrics }" :role="expanded ? 'dialog' : 'region'" aria-label="播放器"
      :aria-modal="expanded || undefined" @keydown.esc="expand(false)">
      <div class="topline" v-if="expanded">
        <button ref="closer" aria-label="收起播放页" @click="expand(false)"><ChevronDown/></button>
        <strong>{{ playing ? '正在播放' : '当前歌曲' }} <span>{{ index + 1 }} / {{ queue.length }}</span></strong>
        <button class="switch-panel" :aria-pressed="showLyrics" @click="showLyrics=!showLyrics">{{ showLyrics ? '封面' : '歌词' }}</button>
      </div>
      <p class="sync-error" v-if="expanded && favoriteError && !status" role="alert">{{ favoriteError }}<button @click="refresh">重新同步</button></p>
      <div v-if="status" class="recovery" :role="playbackError ? 'alert' : 'status'">
        <span>{{ status }}</span>
        <button v-if="playbackError || stalled" @click="retry">重试</button>
        <button v-if="(playbackError || stalled) && canSkip('next')" @click="advance('next')">跳过</button>
      </div>
      <audio ref="audio" @progress="syncBuffer" @durationchange="metadataLoaded" @canplay="metadataLoaded" @emptied="buffered=[]"
         @playing="playing=true;recovery.reset()" @volumechange="saveSettings" @seeked="syncBuffer();updateTime();saveProgress()" @pause="playing=false;recovery.clearWait();updateTime();saveProgress()"
        @waiting="!audio!.paused && recovery.waiting()" @timeupdate="updateTime" @loadedmetadata="metadataLoaded"
        @ended="recovery.clearWait();advance('ended')" @error="audio!.error && failed()"/>
      <div class="now">
        <button v-if="current && !expanded" ref="opener" aria-label="展开播放页" title="展开播放页" @click="expand(true)"></button>
        <LyricsPanel :prefix="prefix" :style="{'--lyric-scale':lyricSize/100}" v-if="showLyrics && current" :key="current.id" :song="current" :admin="!!account?.admin" :id="current.id" :seconds="elapsed" :load="client.lyrics" @seek="seekTo"/>
        <Cover v-if="current" :id="current.coverArt" :load="client.cover">
          <button v-if="expanded && !showLyrics" class="cover-lyrics" aria-label="点击封面查看歌词" title="查看歌词" @click="showLyrics=true"></button>
        </Cover>
        <img v-else class="idle-icon" src="/icon.svg?v=2" alt="">
        <span class="info">
        <strong>{{ current?.title || '尚未播放' }}</strong>
        <small>{{ current?.artist }}<span v-if="expanded && current?.album" class="now-album">{{ current.album }}</span></small>
        </span>
        <ChevronUp v-if="current && !expanded" class="up"/>
      </div>
      <div class="controls">
        <button aria-label="上一首" :disabled="!canSkip('previous')" @click="advance('previous')"><SkipBack/></button>
        <button class="play" :aria-busy="buffering" :aria-label="playing || buffering?'暂停':'播放'" :disabled="!current && !rows.length && !queue.length" @click="toggle">
          <LoaderCircle v-if="buffering" class="buffer-spinner" aria-hidden="true"/>
          <component v-else :is="playing ? Pause : Play" fill="currentColor"/>
        </button>
        <button aria-label="下一首" :disabled="!canSkip('next')" @click="advance('next')"><SkipForward/></button>
      </div>
      <div class="seek">{{ clock(elapsed) }}
        <div class="timeline">
          <div class="rail" aria-hidden="true">
            <span v-for="(range,i) in buffered" :key="i" class="buffered" :style="range"/>
            <span class="played" :style="{width:duration ? elapsed / duration * 100 + '%' : '0%'}"/>
          </div>
          <input type="range" aria-label="进度" min="0" :max="duration" step=".1" :value="elapsed" :disabled="!current || playbackError" @input="seek">
        </div>
        {{ clock(duration) }}
      </div>
      <Volume :audio="audio" :expanded="expanded"/>
      <div class="extras">
        <FavoriteButton v-if="current && account?.permissions?.favorites!==false" :liked="ids.has(current.id)" :ready="ready"
          :busy="loading || pending.has(current.id)" @click="favorite(current)"/>
        <label class="mode" :class="{ enabled: mode !== 'order' }" :title="modes[mode].label">
          <component :is="modes[mode].icon" aria-hidden="true"/>
          <span>{{ modes[mode].label }}</span>
          <select aria-label="播放模式" v-model="mode">
            <option v-for="(item, key) in modes" :key="key" :value="key">{{ item.label }}</option>
          </select>
        </label>
        <button class="queue-link" title="查看播放队列" aria-label="查看播放队列" @click="openQueue">
          <ListMusic/><span v-if="expanded">播放队列</span>
        </button>
      </div>
    </footer>
  </template>
</template>

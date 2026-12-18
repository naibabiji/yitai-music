<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, toRaw, watch } from 'vue'
import { Play, ListMusic, ChevronRight, Plus, Settings2, Headphones, Search } from '@lucide/vue'
import { api } from './api'
import { checkSource, type Source } from './lx'
import { availableQualities, qualities, type Quality, type Capabilities, type Platform } from './lxCatalog'
import { clock, type QueueItem } from './onlineQueue'
import { onlineEntry } from './onlineFallback'
import { directories, tabs, useOnlineSearch } from './onlineSearch'

const emit=defineEmits<{play:[songs:QueueItem[],index:number],add:[song:QueueItem],settings:[]}>()
const query=defineModel<string>({required:true})
const {active,visible,detail,results,empty,select,search,load}=useOnlineSearch()
const label=computed(()=>active.value==='all'?'酷我、酷狗和网易云':active.value==='lists'?'酷狗':tabs[active.value])
const sources = ref<Source[]>([])
const selected = ref(''), sourceStatus = ref(''), inspecting = ref(false)
const prepared=shallowRef<{sourceId:string, shared?:boolean, capabilities:Capabilities,lyricSources:Platform[]}>()
const preferred=ref<Quality>()
const choices=computed(()=>{
  const caps=prepared.value?.capabilities
  const tab=active.value
  if(tab==='vps')return []
  if(tab==='all')return qualities.filter(q=>directories.some(key=>caps?.[key]?.includes(q)))
  return caps?.[tab==='lists'?'kg':tab] ?? []
})
watch(choices,values=>{if(preferred.value && !values.includes(preferred.value))preferred.value=undefined})
let check:AbortController | undefined
let refreshId=0
async function refresh(){
  const id=++refreshId
  try{
    const data=await api<Source[]>('sources')
    if(id!==refreshId)return
    sources.value=data
    if (!data.some(s=>s.id===selected.value)) {
      selected.value=data.find(s=>s.shared)?.id ?? ''
    }
    await prepare()
  } catch { if(id===refreshId)sourceStatus.value='音源列表读取失败，请重新打开在线音乐' }
}
async function prepare(){
  check?.abort()
  const source=sources.value.find(item=>item.id===selected.value)
  prepared.value=undefined
  preferred.value=undefined
  sourceStatus.value=''
  inspecting.value=false
  if(!source)return
  const controller=check=new AbortController()
  inspecting.value=true
  try{
    const {capabilities,lyricSources}=await checkSource(source,controller.signal)
    if(controller.signal.aborted)return
    prepared.value={sourceId:source.id,capabilities,lyricSources,shared:source.shared}
  }catch(error){
    if (!controller.signal.aborted)sourceStatus.value=error instanceof Error?error.message:'音源初始化失败'
  }finally{if(check===controller) inspecting.value=false}
}
onMounted(refresh)
onUnmounted(()=>{refreshId++;check?.abort()})
defineExpose({search:()=>search(query.value),refresh,choices,preferred})

const rows=computed(()=>{
  const source=prepared.value
  return results.value.map(raw=>{
    const song=toRaw(raw)
    if('vps' in song)return {song,entry:song}
    const available=source && availableQualities(song,source.capabilities)
    const quality=preferred.value ?? available?.[0]
    let entry:QueueItem|undefined
    if(source && quality && available?.includes(quality)){
      entry=onlineEntry(song,quality,source,!preferred.value)
    }
    return {song,entry}
  })
})
const grouped=computed(()=>{
  const groups:Record<'vps'|'kw'|'kg'|'wy'|'lists',typeof rows.value>={vps:[],kw:[],kg:[],wy:[],lists:[]}
  for(const row of rows.value){
    const source=detail.value?'lists':'vps' in row.song?'vps':row.song.source
    groups[source].push(row)
  }
  return groups
})
const playable=computed(()=>rows.value.flatMap(row=>row.entry?[row.entry]:[]))
function play(song?:QueueItem){
  const i=song?playable.value.indexOf(song):0
  if(i>=0 && playable.value.length)emit('play',playable.value,i)
}
</script>

<template>
  <section class="online" aria-label="在线音乐">
    <nav aria-label="搜索范围">
      <button v-for="(name,key) in tabs" :key="key" :aria-pressed="active===key" @click="select(key)">{{name}}</button>
    </nav>
    <p class="hint">{{active==='vps'?'仅搜索 VPS 私人曲库。':'搜索词会经本站发送到'+label+'。'}}</p>
    <div v-if="active!=='vps'" class="choices">
      <select aria-label="播放音源" v-model="selected" @change="prepare">
        <option value="">选择播放音源</option>
        <option v-for="src in sources" :key="src.id" :value="src.id">{{src.name || src.url?.split(/[?#]/)[0]}}</option>
      </select>
      <select v-if="choices.length" aria-label="在线音质" v-model="preferred">
        <option :value="undefined">自动音质</option>
        <option v-for="q in choices" :key="q" :value="q">{{q}}</option>
      </select>
      <button v-if="!sources.length" @click="emit('settings')"><Settings2/>添加音源</button>
    </div>
    <template v-if="active!=='vps'">
      <p v-if="inspecting" role="status">正在连接音源…</p>
      <p v-else-if="sourceStatus" role="alert">{{sourceStatus}} <button v-if="selected" @click="prepare">重试</button></p>
      <p v-else-if="prepared && !choices.length">该音源不支持{{label}}，请切换平台或音源。</p>
      <p v-else-if="!prepared">可先搜索并播放 VPS 歌曲。播放在线歌曲前请选择音源。</p>
    </template>
    <p v-if="empty" role="alert">请输入歌曲、歌手或歌单名称</p>
    <section v-if="!visible.length" class="intro">
      <div>
        <small><Headphones :size="18"/> {{active==='all'?'私人曲库 · 酷我 · 酷狗 · 网易云':tabs[active]}}</small>
        <h1>{{active==='lists'?'找一张歌单':'今天想听什么？'}}</h1>
        <p>{{active==='lists'?'输入关键词，查找酷狗公开歌单。':'点击歌曲即可播放，用 ＋ 把不同来源的歌曲加入同一队列。'}}</p>
        <form @submit.prevent="search(query)">
          <input v-model="query" type="search" aria-label="卡片搜索" placeholder="歌曲、歌手或歌单" enterkeyhint="search">
          <button type="submit"><Search :size="18"/>开始搜索</button>
        </form>
      </div>
      <div class="disc" aria-hidden="true"></div>
    </section>
    <div v-if="detail" class="line">
      <button @click="detail=undefined">返回歌单</button>
      <strong>{{detail.list.name}}</strong>
      <small v-if="detail.list.count>results.length">仅显示部分曲目</small>
    </div>
    <div class="line" v-if="rows.length">
      <span>歌曲 · {{rows.length}}</span>
      <button class="primary" :disabled="!playable.length" @click="play()"><Play/>播放可用的 {{playable.length}} 首</button>
    </div>
    <section v-for="group in visible" :key="group.source" class="results" :aria-label="tabs[group.source]">
      <h3 v-if="!detail">{{group.source==='lists'?'酷狗歌单':tabs[group.source]}}</h3>
      <div v-for="({song,entry},i) in grouped[group.source]" :key="i" class="entry-line">
        <button class="song" :disabled="!entry" @click="play(entry)">
          <span class="text">
            <strong>{{'vps' in song?song.title:song.name}}</strong>
            <small>{{'vps' in song?song.artist:song.singer}} · {{('vps' in song?song.album:song.albumName)||'未知专辑'}}</small>
          </span>
          <small class="tag">{{'vps' in song?'VPS':entry && 'online' in entry?entry.online.track.quality:prepared?'不可用':'待选源'}}</small>
          <small>{{clock(song.duration)}}</small>
        </button>
        <button aria-label="加入队列" title="加入队列" :disabled="!entry" @click="entry && emit('add',entry)"><Plus/></button>
      </div>
      <template v-if="!detail">
        <button class="entry-line" v-for="item in group.lists" :key="item.id" @click="load(group,item)">
          <ListMusic/><span class="text"><strong>{{item.name}}</strong><small>{{item.count}} 首</small></span><ChevronRight/>
        </button>
        <p v-if="group.loading" role="status">正在查询{{tabs[group.source]}}…</p>
        <p v-else-if="group.error" role="alert">{{group.error}}</p>
        <p v-else-if="!group.songs.length&&!group.lists.length">没有找到相关结果</p>
        <button v-if="group.more&&!group.loading" class="more" @click="load(group)">加载更多</button>
      </template>
    </section>
  </section>
</template>

<style scoped>
.intro{isolation:isolate;overflow:hidden;position:relative;padding:clamp(24px,5vw,58px);margin:24px 0;background:radial-gradient(ellipse at 80% 0,#f3baff70,transparent 48%),linear-gradient(125deg,#311453,#6c30b2 60%,#ce83ee);color:white;border-radius:24px}
.intro small{display:flex;gap:8px;align-items:center;color:#dbe7ff;letter-spacing:.06em}
.intro h1{margin:20px 0 10px;font-size:clamp(25px,4vw,42px)}
.intro p{max-width:60%;color:#edf0ff;line-height:1.7;font-size:14px}
.intro form{display:flex;align-items:center;max-width:465px;margin-top:26px;background:white;border-radius:28px;padding:4px}
.intro form:focus-within{outline:2px solid #abbaff;outline-offset:3px}
.intro input{min-width:0;flex:1;padding:0 12px;color:#202456;background:transparent;border:0;outline:none;font-size:16px}
.intro input::placeholder{color:#656b86}
.intro button{padding:0 clamp(10px,3vw,20px);white-space:nowrap;background:#6926b9;color:white;border-radius:24px;font-weight:600}
@media(max-width:400px){.intro button svg{display:none}.intro input{padding:0 7px}}
.disc{position:absolute;z-index:-1;top:13%;right:-3%;width:40%;aspect-ratio:1;border-radius:50%;background:repeating-radial-gradient(circle,transparent 0 3px,#c3d9ff26 4px 5px),conic-gradient(#161b46,#986bbf,#131639,#0c0c27,#9f6acd,#161b46);box-shadow:0 0 0 12px #ffffff12,0 0 0 40px #ffffff0d,0 12px 34px #03062599}
.disc:after{content:'';position:absolute;inset:32%;border-radius:50%;background:radial-gradient(circle,#161a38 0 7%,transparent 8%),linear-gradient(125deg,#dcd5ff,#a768ff,#ffb2d3)}
@media(max-width:580px){.disc{width:63%;right:-30%;top:22%}.intro p{max-width:68%}.intro h1{margin-top:16px}}
nav{border-bottom:1px solid var(--line);gap:clamp(6px,4vw,34px);overflow:auto}
nav button{white-space:nowrap}
nav [aria-pressed=true]{border-color:var(--blue);color:var(--blue);font-weight:700}
.hint{font-size:13px;margin:14px 0}
.choices,.line,.entry-line,.song{display:flex;align-items:center;gap:10px}
.choices,.line{flex-wrap:wrap;margin:12px 0;justify-content:space-between}
.choices select{max-width:100%;min-width:0;font:inherit;padding:8px;border-radius:10px;border:1px solid var(--line);background:white}
.choices select:first-child{flex:1}
.choices button,.more{color:var(--blue)}
.results{box-shadow:0 4px 18px #31498406;margin-top:20px;padding:0 18px 10px;border:1px solid var(--line);border-radius:16px;background:white}
h3{display:flex;align-items:center;gap:9px;font-size:16px;margin:16px 0 8px}
h3:before{content:'';width:4px;height:16px;border-radius:3px;background:var(--blue)}
.results[aria-label="私人曲库"] h3:before{background:#168578}
.results[aria-label="酷我"] h3:before{background:#e79e25}
.entry-line{width:100%;border-top:1px solid var(--line);padding:6px 0}
.song,.text{flex:1;min-width:0;text-align:left}
.text strong,.text small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.text small{margin-top:4px}
.tag{background:var(--tint);color:var(--blue);padding:3px 7px;border-radius:6px}
.more{margin:auto}
@media(max-width:380px){
  nav{gap:4px;font-size:13px}
  nav button{min-width:0}
}
@media(max-width:480px){
  .choices,.entry-line,.song{gap:5px}
  .choices select,.choices button{font-size:13px}
  .results{padding-inline:10px}
  .choices button svg{display:none}
}
</style>

<script setup lang="ts">
import {ref,onUnmounted} from 'vue'
import {api,type Song} from './api'
import {rankMatches,type Match} from './lyrics'
import {attachLyric,message,scanComplete,extension,type Entry} from './library'

const props=defineProps<{devicePreview?:boolean,song:Song,admin:boolean,target?:Entry}>()
const emit=defineEmits<{preview:[text:string],saved:[]}>()
const title=ref(props.song.title),artist=ref(props.song.artist||'')
const matches=ref<Match[]>([]),selected=ref<Match>()
const status=ref(''),busy=ref(false)
const controller=new AbortController()
onUnmounted(()=>controller.abort())
async function search(){
  if(busy.value||!title.value.trim())return
  busy.value=true
  status.value='正在查找…'
  matches.value=[]
  selected.value=undefined
  const params=new URLSearchParams({track_name:title.value.trim()})
  if(artist.value.trim())params.set('artist_name',artist.value.trim())
  const timeout=new AbortController()
  const timer=setTimeout(()=>timeout.abort(),12000)
  const cancel=()=>timeout.abort()
  controller.signal.addEventListener('abort',cancel)
  try{
    const response=await fetch('https://lrclib.net/api/search?'+params,{
      credentials:'omit',referrerPolicy:'no-referrer',signal:timeout.signal
    })
    if(!response.ok)throw Error()
    matches.value=rankMatches(await response.json(),props.song.duration)
    status.value=matches.value.length?'按时长接近程度排列':'未找到歌词，请调整歌名或歌手'
  }catch{status.value='LRCLIB 暂时无法访问，请稍后重试'}
  finally{controller.signal.removeEventListener('abort',cancel);clearTimeout(timer);busy.value=false}
}
async function save(file:File){
  if(busy.value)return
  busy.value=true
  status.value='正在保存…'
  const id=props.song.id
  try{
    const song=props.target?.path??await api<string>('songFile',{id})
    const replace=props.target?.lyrics?.find(f=>extension(f.path)===extension(file.name))
    if(replace&&!confirm('替换「'+replace.path+'」？原歌词将被覆盖。')){status.value='';return}
    if(controller.signal.aborted)return
    await attachLyric(song,file,replace)
    status.value='歌词已保存，正在扫描…'
    try{
      if(!await scanComplete())status.value='已保存，扫描完成后请重新打开歌词'
      else emit('saved')
    }
    catch{status.value='歌词已保存，请在曲库管理中重新扫描'}
  }catch(e){status.value=message(e)}
  finally{busy.value=false}
}
function upload(event:Event){
  const input=event.target as HTMLInputElement
  const file=input.files?.[0]
  input.value=''
  if(file)void save(file)
}
function choose(row:Match){
  status.value=''
  selected.value=row
  emit('preview',row.syncedLyrics?.trim()||row.plainLyrics||'')
}
function keep(row:Match){
  const synced=row.syncedLyrics?.trim()
  void save(new File([synced||row.plainLyrics||''],synced?'online.lrc':'online.txt'))
}
</script>
<template>
  <div class="lookup">
    <template v-if="!selected">
      <template v-if="admin&&!target">
        <input ref="local" type="file" hidden accept=".lrc,.txt" @change="upload">
        <button :disabled="busy" @click="($refs.local as HTMLInputElement).click()">上传歌词</button>
        <small>LRC 或 TXT · 自动匹配当前歌曲</small>
      </template>
      <form @submit.prevent="search">
        <input aria-label="歌词歌名" v-model="title" placeholder="歌名" required>
        <input aria-label="歌词歌手" v-model="artist" placeholder="歌手（可选）">
        <button :disabled="busy">在线查找</button>
      </form>
      <small>点击查找将向 LRCLIB 发送歌名和歌手</small>
      <p role="status">{{status}}</p>
      <button class="match" v-for="(row,i) in matches" :key="i" @click="choose(row)">
        {{row.trackName}} · {{row.artistName}} · {{Math.round(row.duration)}} 秒 · {{row.syncedLyrics?'同步':'文本'}}
        <small>{{row.albumName}}</small>
      </button>
    </template>
    <template v-else>
      <p v-if="status" role="status">{{status}}</p>
      <div class="preview-actions">
        <button :disabled="busy" @click="selected=undefined;emit('preview','')">重选</button>
        <button v-if="admin" :disabled="busy" @click="keep(selected)">保存到曲库</button>
        <small v-else>{{devicePreview?'可随在线歌词缓存在本机':'仅本次预览'}}</small>
      </div>
    </template>
  </div>
</template>
<style scoped>
.lookup{width:100%;overflow:auto;max-height:100%;overflow-wrap:anywhere;font-size:14px}
.lookup button{color:var(--blue);margin:auto;padding:0 6px}
.lookup small{display:block;color:var(--muted);font-size:12px;line-height:1.5}
form,.preview-actions{display:flex;align-items:center;gap:6px;margin:10px 0 5px}
form input{flex:1;width:0;min-width:0;border:1px solid var(--line);border-radius:8px;background:var(--paper);color:inherit;padding:8px 5px}
.match{display:block;width:100%;border-top:1px solid var(--line);padding:8px!important}
</style>

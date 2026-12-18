<script setup lang="ts">
import {computed,ref} from 'vue'
import {api} from './api'
import {attachLyric,extension,lyricKey,message,scanLibrary,type Entry,type Library,type Versions} from './library'
import {read,store} from './profile'
import {prepareLyrics} from './lyrics'
import LyricSearch from './LyricSearch.vue'
const props=defineProps<{song:Entry,prefix:string}>()
const emit=defineEmits<{changed:[result:string]}>()
const busy=ref(false),status=ref(''),info=ref<Versions>()
const chosen=ref(''),preview=ref(''),online=ref(false)
const local=ref<HTMLInputElement>(),replace=ref<Entry>(),moving=ref<Entry>()
const query=ref(''),targets=ref<Entry[]>([])
const preference=computed(()=>lyricKey(props.prefix,info.value?.song.id||''))
api<Versions>('versions',{file:props.song}).then(result=>{
  info.value=result
  chosen.value=read<{source:string}>(preference.value).source||''
}).catch(e=>{status.value=message(e)})
const versions=computed(()=>{
  const external=(props.song.lyrics??[]).map(file=>({
    file,key:extension(file.path),label:file.path,text:info.value?.texts[file.path]??''
  })).sort((a,b)=>a.key.localeCompare(b.key))
  const embedded=(info.value?.embedded??[]).map((item,i)=>({
    file:undefined,key:'embedded-'+i,label:'内嵌歌词 '+(i+1)+' · 只读',
    text:prepareLyrics([item]).map(row=>{
      if(row.start===undefined)return row.value
      const time=String(Math.floor(row.start/60000)).padStart(2,'0')+':'+(row.start%60000/1000).toFixed(3).padStart(6,'0')
      return '['+time+']'+row.value
    }).join('\n')
  }))
  return [...external,...embedded]
})
const current=computed(()=>{
  const available=versions.value.filter(v=>v.text.trim())
  return available.find(v=>v.key===chosen.value)??available.find(v=>v.file)
    ??available.find(v=>info.value?.embedded?.[Number(v.key.slice(9))]?.synced)??available[0]
})
function prefer(source:string){
  if(!store(preference.value,{source})){status.value='浏览器未能保存偏好';return}
  chosen.value=source
  status.value=source?'本账号在当前浏览器优先显示所选版本':'已恢复自动选择'
}
function download(text:string,name:string){
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}))
  a.download=name.split('/').at(-1)!
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
async function change(task:()=>Promise<unknown>){
  if(busy.value)return
  busy.value=true
  status.value='处理中…'
  try{
    await task()
    status.value='正在扫描…'
    try{emit('changed',await scanLibrary())}
    catch{emit('changed','歌词已更改，请重新扫描曲库')}
  }catch(e){status.value=message(e)}
  finally{busy.value=false}
}
function pick(file?:Entry){
  replace.value=file
  local.value!.accept=file?'.'+extension(file.path):'.lrc,.txt'
  local.value!.click()
}
function add(e:Event){
  const el=e.target as HTMLInputElement
  const file=el.files?.[0],old=replace.value
  el.value=''
  if(!file||old&&!confirm('用「'+file.name+'」替换「'+old.path+'」？原歌词将被覆盖。'))return
  void change(()=>attachLyric(props.song.path,file,old))
}
function remove(file:Entry){
  if(confirm('永久删除歌词文件「'+file.path+'」？音频会保留。'))void change(()=>api('removeLyric',{song:props.song,file}))
}
async function search(){
  busy.value=true
  try{
    const result=await api<Library>('files',{query:query.value,targetsOnly:true})
    targets.value=result.files.filter(f=>f.path!==props.song.path)
    status.value=result.pages>1?'仅列出前 20 项，请细化路径':targets.value.length?'':'没有其他匹配歌曲'
  }catch(e){status.value=message(e)}
  finally{busy.value=false}
}
function reassign(target:string){
  const file=moving.value
  if(file&&confirm('将「'+file.path+'」改为与「'+target+'」同名并移至对应目录？'))void change(()=>api('reassign',{file,song:props.song,target}))
}
</script>
<template>
  <p>{{song.path}}</p>
  <p v-if="!info&&!status">正在获取歌词版本…</p>
  <template v-if="info">
    <small>{{!info.indexed?'内嵌状态待确认，请检查扫描或重新登录':info.embedded?.length?'含内嵌歌词':'未检测到内嵌歌词'}}</small>
    <section v-for="v in versions" :key="v.label">
      <strong>{{v.label}}</strong> <small v-if="current===v">当前使用</small>
      <p v-if="!v.text">暂时无法读取内容，请检查编码和文件大小。</p>
      <div>
        <button :disabled="!v.text" @click="preview=preview===v.text?'':v.text">预览</button>
        <button :disabled="!v.text" @click="download(v.text,v.file?.path??song.path.replace(/\.[^.]+$/,v.text.startsWith('[')?'.lrc':'.txt'))">下载</button>
        <button :disabled="!info.indexed||!v.text||busy" @click="prefer(v.key)">优先使用</button>
        <template v-if="v.file">
          <button :disabled="busy" @click="pick(v.file)">替换</button>
          <button :disabled="busy" @click="moving=v.file;online=false;targets=[];query='';search()">重命名并关联</button>
          <button class="danger" :disabled="busy" @click="remove(v.file)">删除歌词</button>
        </template>
      </div>
      <pre v-if="preview&&preview===v.text">{{v.text}}</pre>
    </section>
    <p v-if="!versions.length&&info.indexed">暂无歌词</p>
    <button v-if="chosen" @click="prefer('')">恢复自动选择</button>
    <small>优先版本仅在本账号当前浏览器生效。自动顺序为 LRC、TXT、内嵌。上传时自动匹配歌曲文件名。</small>
    <input ref="local" accept=".lrc,.txt" hidden type="file" @change="add">
    <div>
      <button :disabled="busy" @click="pick()">上传歌词</button>
      <button v-if="info.indexed" :disabled="busy" @click="online=!online;moving=undefined;preview=''">{{online?'关闭查找':'重新在线查找'}}</button>
    </div>
    <section v-if="moving">
      <strong>为 {{moving.path}} 选择新歌曲</strong>
      <form @submit.prevent="search"><input aria-label="目标歌曲" placeholder="搜索文件名或路径" v-model="query"><button :disabled="busy">搜索</button></form>
      <button v-for="f in targets" :key="f.path" :disabled="busy" @click="reassign(f.path)">{{f.path}}</button>
    </section>
    <section v-if="online">
      <LyricSearch :target="song" :song="info.song" admin @preview="preview=$event" @saved="emit('changed','歌词已保存')"/>
      <pre v-if="preview">{{preview}}</pre>
    </section>
  </template>
  <p role="status">{{status}}</p>
</template>
<style scoped>
p,section{margin:12px 0}
section{border-top:1px solid var(--line);padding-top:12px}
div,form{display:flex;gap:0 12px;flex-wrap:wrap}
button{color:var(--blue);font-size:14px;white-space:normal;overflow-wrap:anywhere;text-align:left}
small{color:var(--muted)}
.danger{color:var(--danger)}
pre{max-height:23vh;overflow:auto;white-space:pre-wrap;font:inherit;line-height:1.7;background:var(--canvas);padding:10px}
</style>

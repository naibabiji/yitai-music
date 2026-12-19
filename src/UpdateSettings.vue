<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { api } from './api'

const props=defineProps<{ version:string }>()
interface Release { latest:string; available:boolean; notes:string }
interface Status { current:string; supported:boolean; state?:string; message?:string; target?:string }
const release=ref<Release>()
const status=ref<Status>()
const busy=ref(false)
const error=ref('')
const reconnecting=ref(false)
let timer:number|undefined
let closed=false
let retries=0
async function refresh(){
  try{
    const next=await api<Status>('updateStatus')
    if(closed)return
    status.value=next
    retries=0
    reconnecting.value=false
    if(next.state!=='running'){
      if(next.current!==props.version)release.value=undefined
      return
    }
  }catch{
    if(closed)return
    reconnecting.value=true
    if(++retries>60){
      error.value='暂时无法连接更新服务，请稍后重新打开版本更新。'
      reconnecting.value=false
      return
    }
  }
  timer=window.setTimeout(refresh,2000)
}
onMounted(refresh)
onUnmounted(()=>{closed=true;window.clearTimeout(timer)})
async function check(){
  busy.value=true
  error.value=''
  release.value=undefined
  try{
    release.value=await api<Release>('checkUpdate')
  }catch(e){
    error.value=e instanceof Error?e.message:'检查失败，请稍后重试'
  }finally{busy.value=false}
}
async function install(){
  if(!release.value?.available || busy.value)return
  busy.value=true
  error.value=''
  try{
    await api('startUpdate',{version:release.value.latest})
    release.value=undefined
  }catch(e){
    error.value=e instanceof Error?e.message:'未能确认更新，请查看当前状态'
  }finally{
    await refresh()
    busy.value=false
  }
}
function reload(){location.reload()}
</script>

<template>
  <section>
    <div class="version">
      <span>当前版本 <strong>{{status?.current||version}}</strong></span>
      <button v-if="status?.current && status.current!==version && status.state!=='running'" class="primary" @click="reload">刷新播放器</button>
      <button v-else class="primary" :disabled="busy||reconnecting||status?.state==='running'" @click="check">{{busy?'请稍候…':'检查更新'}}</button>
    </div>
    <p v-if="error" role="alert">{{error}}</p>
    <p v-if="reconnecting" role="status">正在重新连接播放器…</p>
    <p v-else-if="status?.message && !release" role="status">{{status.message}}</p>
    <template v-if="release">
      <p role="status">{{release.available?'发现新版本 '+release.latest:'暂无更高版本'}}</p>
      <template v-if="release.available">
        <h3>更新内容</h3>
        <p class="notes">{{release.notes||'本次发布未附更新说明。'}}</p>
        <a :href="'https://github.com/naibabiji/yitai-music/releases/tag/'+release.latest" target="_blank" rel="noopener noreferrer">查看正式版详情</a>
        <template v-if="status?.supported">
          <p>更新时播放会短暂中断。保留账号、歌曲和设置，启动失败会尝试恢复旧版。</p>
          <button class="primary" :disabled="busy||reconnecting||status.state==='running'" @click="install">立即更新</button>
        </template>
        <p v-else-if="status">这台主机尚未启用网页更新服务。可由主机管理员运行 ytmusic update。</p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.version{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:16px 0}
strong,a{color:var(--blue)}
h3{font-size:15px}
p,a{font-size:14px;line-height:1.6;overflow-wrap:anywhere}
.notes{white-space:pre-wrap}
</style>

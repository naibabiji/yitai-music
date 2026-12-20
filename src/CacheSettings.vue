<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { invalidateBrowse } from './browseCache'
import { api } from './api'
import { HardDrive, RefreshCw } from '@lucide/vue'
import { configure, type MediaKind, defaults, limits, MiB, usage, type Preferences } from './mediaStore'
import { knownNetwork, mediaProblem } from './mediaClient'

const emit=defineEmits<{stop:[],manage:[]}>()
const props=defineProps<{scope:string,online?:boolean,admin?:boolean}>()
const stats=ref<Awaited<ReturnType<typeof usage>>>()
const prefs=computed(()=>stats.value?.prefs ?? defaults)
const total=computed(()=>(stats.value?.songs ?? 0)+(stats.value?.assets ?? 0))
const unavailable=ref(false), busy=ref(false), audioReady=ref(false)
const message=ref('')
const wifiSupported=knownNetwork()
const categories:Record<MediaKind,string>={songs:'歌曲',covers:'封面',lyrics:'歌词'}
type Disk={count:number,songs:number,lyrics:number,other:number,free:number,used:number,capacity:number}
const disk=ref<Disk>()
const scanning=ref(false), scanError=ref(false)
const lifetime=new AbortController()
async function scan(){
  if(scanning.value) return
  scanning.value=true
  scanError.value=false
  try {disk.value=await api<Disk>('storage',{},lifetime.signal)}
  catch {scanError.value=true;disk.value=undefined}
  finally {scanning.value=false}
}
let timer:number
function format(bytes:number){
  if(!bytes) return '0 B'
  if(bytes<1024) return bytes+' B'
  if(bytes<MiB) return Math.ceil(bytes/1024)+' KB'
  const gb=bytes>=1024*MiB
  return Number((bytes/(gb?1024*MiB:MiB)).toFixed(2))+(gb?' GB':' MB')
}
async function refresh(){
  audioReady.value=!!navigator.serviceWorker?.controller
  try { stats.value=await usage(props.scope); unavailable.value=false }
  catch { unavailable.value=true }
}
async function update(changes:Partial<Preferences>,clear:boolean|MediaKind=false){
  busy.value=true
  message.value=''
  try {
    if(clear || changes.enabled===false)emit('stop')
    await configure(props.scope,changes,clear)
    if(clear || changes.enabled!==undefined)invalidateBrowse(changes.enabled)
    if(clear) message.value=typeof clear==='string' ? '已清理本机'+categories[clear]+'缓存。' : '已清理本机缓存，服务器文件未受影响。'
  } catch { message.value='操作失败，请检查浏览器存储权限及剩余空间。' }
  await refresh()
  busy.value=false
}
onMounted(()=>{
  if(props.admin && !props.online) void scan()
  void refresh()
  timer=window.setInterval(()=>{if(!busy.value) void refresh()},2000)
})
onUnmounted(()=>{clearInterval(timer);lifetime.abort()})
</script>

<template>
  <section v-if="admin && !online" class="disk" aria-label="VPS 硬盘占用">
    <div class="line"><strong><HardDrive/> 曲库所在硬盘</strong>
      <button class="inline" :disabled="scanning" @click="scan"><RefreshCw/>{{scanning?'检测中':'重新检测'}}</button>
    </div>
    <p v-if="scanError" role="alert">无法读取曲库空间，请重新检测。</p>
    <template v-if="disk">
      <div class="line small"><span>已用 {{format(disk.used)}}</span>共 {{format(disk.capacity)}}</div>
      <progress aria-label="硬盘已用空间" :value="disk.used" :max="disk.capacity"></progress>
      <div class="line small"><span>可用空间</span><strong>{{format(disk.free)}}</strong></div>
      <div class="line subtotal"><strong>曲库文件</strong>{{format(disk.songs+disk.lyrics+disk.other)}}</div>
      <div class="line small"><span>歌曲 · {{disk.count}} 首</span>{{format(disk.songs)}}</div>
      <div class="line small"><span>独立歌词文件</span>{{format(disk.lyrics)}}</div>
      <div class="line small"><span>其他文件</span>{{format(disk.other)}}</div>
      <p>硬盘已用空间包含其他服务。保存到 VPS 的在线歌曲已计入曲库。</p>
    </template>
    <button @click="emit('manage')">管理曲库文件</button>
  </section>
  <h3>{{online?'本机在线缓存':'本机曲库缓存'}}</h3>
  <p v-if="online">仅缓存此账号在本机播放的在线歌曲及歌词。缓存可能额外消耗流量，音源限制读取时仅在线播放。</p>
  <p>只清理当前账号的浏览器缓存，不影响 VPS 文件。</p>
  <p v-if="unavailable" role="status">当前浏览器无法使用本地存储，已使用在线播放。</p>
  <template v-else-if="stats">
    <div class="line"><strong>已用 {{ format(total) }}</strong><span>上限 {{ format(prefs.limit*MiB) }}</span></div>
    <progress aria-label="缓存用量" :value="total" :max="prefs.limit*MiB"></progress>
    <template v-for="(label,kind) in categories" :key="kind">
      <div class="cache-row small" v-if="!online || kind!=='covers'">
        <span>{{label}}</span><span>{{format(stats[kind])}}</span>
        <button class="inline" :aria-label="'清理'+label+'缓存'" :disabled="busy || !stats[kind]" @click="update({},kind)">清理</button>
      </div>
    </template>
    <p class="hint">实际可用空间受浏览器存储配额和设备剩余空间限制。空间不足时，浏览器可能自动清理缓存。</p>
    <p v-if="stats.prefs.limited" role="status">缓存写入失败，请清理浏览器空间。播放不受影响。</p>
    <p v-if="!online && !audioReady">歌曲缓存暂不可用。{{mediaProblem()}}</p>
    <fieldset :disabled="busy">
      <label>自动缓存<input type="checkbox" :checked="prefs.enabled" @change="update({enabled:!prefs.enabled})"></label>
      <label>缓存空间上限<select :value="prefs.limit" @change="update({limit:Number(($event.target as HTMLSelectElement).value)})">
        <option v-for="limit in limits" :key="limit" :value="limit">{{format(limit*MiB)}}</option>
      </select></label>
      <template v-if="!online">
      <label>提前加载下一首<input type="checkbox" :disabled="!prefs.enabled || !audioReady" :checked="prefs.preload" @change="update({preload:!prefs.preload})"></label>
      <label v-if="wifiSupported">仅在 Wi-Fi 下预加载<input type="checkbox" :disabled="!prefs.enabled || !prefs.preload || !audioReady" :checked="prefs.wifi" @change="update({wifi:!prefs.wifi})"></label>
      <p v-else-if="prefs.preload && prefs.enabled && audioReady">浏览器无法区分 Wi-Fi 和移动网络，预加载可能消耗移动流量。</p>
      </template>
      <p>达到上限时优先清理最久未用的内容。退出登录时会尝试清理此账号的缓存。使用共用设备时，建议先关闭自动缓存并手动清理。服务器上的歌曲不受影响。</p>
      <p class="hint">自动缓存开启时，本页会短时复用列表和搜索结果。刷新页面或清理缓存可重新获取。</p>
      <button @click="update({},true)">清理缓存</button>
    </fieldset>
    <p role="status">{{ message }}</p>
  </template>
</template>

<style scoped>
.disk{border:1px solid var(--line);border-radius:14px;padding:0 12px 12px;margin:10px 0 20px}
.disk strong,.inline{display:inline-flex;align-items:center;gap:5px}
.disk svg{width:16px;height:16px}
.subtotal{border-top:1px solid var(--line);margin:10px 0 4px;padding-top:12px}
h3,.subtotal{font-size:15px}
.cache-row{display:grid;grid-template-columns:1fr auto auto;align-items:center;gap:12px;border-bottom:1px solid var(--line)}
button.inline{width:auto;border:0;justify-content:center;min-width:44px;font-size:13px;padding:0}
button:disabled{opacity:.5}

.hint{background:color-mix(in srgb,var(--blue) 9%,transparent);border-radius:12px;padding:12px}
p,.small{font-size:13px;line-height:1.6}
.line,label{display:flex;align-items:center;justify-content:space-between;gap:8px}
.small{padding:3px 0}
progress{width:100%;height:10px;accent-color:var(--blue);margin:10px 0}
fieldset{border:0;border-top:1px solid var(--line);margin:12px 0 0;padding:8px 0;min-width:0}
label{min-height:46px}
input{height:20px;width:20px;accent-color:var(--blue)}
select{color:inherit;background:#f1f4fa;font:inherit;padding:8px;border:0;border-radius:9px}
button{width:100%;border:1px solid var(--line);border-radius:10px;min-height:44px;color:var(--blue)}
</style>

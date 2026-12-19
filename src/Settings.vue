<script setup lang="ts">
import { ref, onUnmounted, watch } from 'vue'
import { Settings, Timer, X, ExternalLink } from '@lucide/vue'
import CacheSettings from './CacheSettings.vue'
import UpdateSettings from './UpdateSettings.vue'
import UploadSongs from './UploadSongs.vue'
import AccountTools from './AccountTools.vue'
import { api, type Account } from './api'
import type { Mode } from './playback'

type Choice = Mode | 'shuffle'
const props = defineProps<{
  audio?: HTMLAudioElement
  account: Account
  modes: Record<Choice, { label: string }>
  active: boolean
}>()
const theme=defineModel<string>('theme',{required:true})
const changing=ref(false)
const onlineError=ref('')
async function toggleOnline(){
  if(changing.value || !props.account.admin)return
  changing.value=true
  onlineError.value=''
  try {
    const enabled=await api<boolean>('setOnline',{enabled:!props.account.onlineEnabled})
    emit('account',{...props.account,onlineEnabled:enabled,online:enabled && props.account.permissions?.online!==false})
  } catch {
    onlineError.value='无法确认保存结果，请刷新后检查在线音乐开关。'
  } finally {changing.value=false}
}
async function remember(){
  changing.value=true
  try {
    emit('account',await api<Account>('remember',{remember:!props.account.remember}))
  } catch {window.alert('登录设置未能更新，请重试。')}
  finally {changing.value=false}
}
const mode = defineModel<Choice>('mode', { required:true })
const compact = defineModel<boolean>('compact', { required:true })
const size = defineModel<number>('size', { required:true })
const keys = defineModel<boolean>('keys', { required:true })
const sleep = defineModel<number>('sleep', { required:true })
const dialog = ref<HTMLDialogElement>()
const rate = defineModel<number>('rate',{required:true})
const emit=defineEmits<{manage:[],changed:[],refresh:[],account:[value:Account]}>()
const panel=ref<'设置'|'上传歌曲'|'用户管理'|'修改密码'|'存储与缓存'|'版本更新'>('设置')
const uploadOpened=ref(false)
function changePanel(next:typeof panel.value){
  panel.value=next
  if(next==='上传歌曲')uploadOpened.value=true
  dialog.value?.scrollTo(0,0)
}
const remaining = ref('')
let timer: number | undefined
watch(rate, value => {
  if (!props.audio) return
  props.audio.defaultPlaybackRate = value
  props.audio.playbackRate = value
})
watch(sleep, value => {
  clearInterval(timer)
  remaining.value = ''
  if (value <= 0) return
  const deadline = Date.now() + value * 60000
  function tick() {
    const left = Math.ceil((deadline - Date.now()) / 1000)
    if (left <= 0) {
      props.audio?.pause()
      sleep.value = 0
    } else remaining.value = Math.floor(left / 60) + ':' + String(left % 60).padStart(2,'0')
  }
  tick()
  timer = window.setInterval(tick,1000)
})
onUnmounted(() => clearInterval(timer))
function reset() {
  theme.value='light'
  mode.value = 'order'
  rate.value = 1
  sleep.value = 0
  compact.value = false
  size.value = 100
  keys.value = true
}
</script>

<template>
  <button aria-label="设置" title="设置" :class="{timed:sleep}" @click="dialog?.showModal()">
    <Timer v-if="sleep"/><Settings v-else/>
  </button>
  <dialog ref="dialog" @close="changePanel('设置')" aria-labelledby="settings-title">
    <div class="title"><button v-if="panel!=='设置'" @click="changePanel('设置')">返回</button><h2 id="settings-title">{{panel==='设置' && account.online?'我的曲库设置':panel}}</h2>
      <button aria-label="关闭设置" @click="dialog?.close()"><X/></button>
    </div>
    <div v-if="uploadOpened" v-show="panel==='上传歌曲'">
      <UploadSongs :active="panel==='上传歌曲'" @refresh="emit('refresh')"/>
    </div>
    <UpdateSettings v-if="panel==='版本更新' && account.admin && account.playerVersion" :version="account.playerVersion"/>
    <CacheSettings v-if="panel==='存储与缓存'" :scope="account.scope" :admin="account.admin"
      @manage="dialog?.close();emit('manage')"/>
    <AccountTools v-if="panel==='用户管理'||panel==='修改密码'" :key="panel" :users="panel==='用户管理'" @changed="emit('changed')"/>
    <div v-if="panel==='设置'">
    <p class="account">{{ account.username }} · {{account.admin?'管理员':'普通用户'}} · {{ account.remember?'保持登录 30 天':'浏览器会话' }}</p>
    <label>保持登录 30 天<input type="checkbox" :checked="account.remember" :disabled="changing" @change="remember"></label>
    <div class="options">
      <button v-if="account.permissions?.password!==false" @click="changePanel('修改密码')">修改密码</button>
      <button @click="changePanel('存储与缓存')">存储与缓存</button>
      <a href="/netcheck/" target="_blank" rel="noopener noreferrer">网络诊断 <ExternalLink :size="15"/></a>
      <button v-if="account.admin" @click="changePanel('上传歌曲')">上传歌曲</button>
      <button v-if="account.admin" @click="dialog?.close();emit('manage')">曲库管理</button>
      <button v-if="account.admin" @click="changePanel('用户管理')">用户管理</button>
      <button v-if="account.admin && account.playerVersion" @click="changePanel('版本更新')">版本更新</button>
      <a v-if="account.admin && account.adminURL" :href="account.adminURL" target="_blank" rel="noopener noreferrer"
        title="在新窗口打开独立管理后台，可能需要重新登录">高级管理 <ExternalLink :size="15"/></a>
    </div>
    <template v-if="account.admin && account.onlineEnabled!==undefined">
      <button class="online-toggle" type="button" role="switch" aria-label="在线音乐"
        :aria-checked="account.onlineEnabled" :disabled="changing" @click="toggleOnline">
        在线音乐<span aria-hidden="true"></span>
      </button>
      <p class="hint">全站设置。开启后，获授权的用户可切换到在线音乐。关闭会保留音源和歌曲。</p>
      <p v-if="onlineError" role="alert">{{onlineError}}</p>
    </template>
    <p>播放设置、队列和进度保存在此浏览器。定时停止仅本次有效。</p>
    <h3>播放</h3>
    <label>播放方式<select aria-label="播放方式" v-model="mode">
      <option v-for="(item,key) in modes" :key="key" :value="key">{{ item.label }}</option>
    </select></label>
    <label>播放速度<select aria-label="播放速度" v-model="rate">
      <option v-for="n in [0.5,0.75,1,1.25,1.5,2]" :key="n" :value="n">{{ n }}×</option>
    </select></label>
    <label>定时停止<select aria-label="定时停止" v-model="sleep">
      <option :value="0">关闭</option>
      <option :value="-1" :disabled="!active">播完这首</option>
      <option v-for="n in [15,30,60]" :key="n" :value="n">{{ n }} 分钟后</option>
    </select></label>
    <p v-if="remaining">剩余 {{ remaining }}，暂停时继续计时</p>
    <h3>显示与操作</h3>
    <label>主题<select aria-label="主题" v-model="theme"><option value="light">浅色</option><option value="dark">深色</option></select></label>
    <label>歌词字号<select aria-label="歌词字号" v-model="size">
      <option :value="100">标准</option><option :value="120">大</option><option :value="140">特大</option>
    </select></label>
    <label>紧凑歌曲列表<input type="checkbox" v-model="compact"></label>
    <label>键盘快捷键<input type="checkbox" v-model="keys"></label>
    <p>空格播放或暂停，左右方向键快退或快进 5 秒，Shift 加方向键切歌。输入或操作按钮时不触发。</p>
    <div class="actions"><button @click="reset">恢复默认设置</button>
      <button class="primary" @click="dialog?.close()">完成</button></div>
    </div>
  </dialog>
</template>

<style scoped>
.online-toggle{display:flex;align-items:center;justify-content:space-between;width:100%;min-height:46px;padding:0;color:inherit;font:inherit}
.online-toggle span{display:flex;align-items:center;width:42px;height:24px;padding:3px;box-sizing:border-box;border-radius:16px;background:var(--muted)}
.online-toggle span::before{content:"";width:18px;height:18px;border-radius:50%;background:white}
.online-toggle[aria-checked=true] span{background:var(--blue);justify-content:flex-end}
.hint{margin:0;color:var(--muted)}
.options{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:12px 0}
.options a{display:flex;align-items:center;justify-content:center;gap:6px;min-height:42px;text-decoration:none}
.options button,.options a{background:#eff3ff;border-radius:10px;color:var(--blue)}
dialog{width:min(430px,94vw);max-height:90dvh;border:0;padding:18px 24px 22px;border-radius:22px;color:inherit;box-shadow:0 14px 60px #19295333}
dialog::backdrop{background:#14214066}
.title,label,.actions{display:flex;align-items:center;justify-content:space-between;min-height:46px}
h2{margin:0;font-size:22px}
h3{font-size:13px;margin:20px 0 6px;border-bottom:1px solid var(--line);padding-bottom:8px}
h3,.timed,.actions button:not(.primary){color:var(--blue)}
select{font:inherit;color:inherit;background:#f1f4fa;border:0;min-width:124px;padding:8px;border-radius:9px}
input{accent-color:var(--blue);width:20px;height:20px}
p{font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.actions{margin-top:18px}
</style>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

const {online=false}=defineProps<{online?:boolean}>()
const emit=defineEmits<{leave:[]}>()
const switching=ref(false)
const marker='yitai-mode-transition'
let timer:number|undefined
function reset(){
  switching.value=false
  document.documentElement.removeAttribute('data-switch')
}
function change(){
  if(switching.value)return
  switching.value=true
  emit('leave')
  const path=online?'/':'/online/'
  if(matchMedia('(prefers-reduced-motion: reduce)').matches){
    location.assign(path)
    return
  }
  document.documentElement.dataset.switch=online?'out-left':'out-right'
  timer=window.setTimeout(()=>{
    try{sessionStorage.setItem(marker,JSON.stringify({path,time:Date.now()}))}catch{}
    location.assign(path)
  },160)
}
onMounted(()=>{
  window.addEventListener('pageshow',resetRestored)
  try{
    const entry=JSON.parse(sessionStorage.getItem(marker)||'null')
    sessionStorage.removeItem(marker)
    if(entry?.path===location.pathname && Date.now()-entry.time<10000){
      document.documentElement.dataset.switch=online?'in-right':'in-left'
      timer=window.setTimeout(reset,300)
    }
  }catch{}
})
function resetRestored(event:PageTransitionEvent){
  if(event.persisted)reset()
}
onUnmounted(()=>{
  clearTimeout(timer)
  window.removeEventListener('pageshow',resetRestored)
  reset()
})
</script>

<template>
  <button type="button" class="mode-switch" :class="{right:online!==switching}"
    :aria-label="online?'返回私人曲库':'在线音乐'" :title="online?'切换到我的曲库':'切换到在线音乐'"
    @click="change">
    <span>我的曲库</span><span>在线音乐</span>
  </button>
</template>

<style scoped>
.mode-switch{position:relative;isolation:isolate;display:grid;grid-template-columns:1fr 1fr;gap:0;flex:none;padding:4px;border-radius:99px;background:var(--tint);font-size:14px;font-weight:600;min-height:42px;white-space:nowrap}
.mode-switch:before{content:'';position:absolute;inset:4px auto 4px 4px;width:calc(50% - 4px);border-radius:99px;background:#304fda;box-shadow:0 2px 7px #24378730;transition:transform .16s ease-out;z-index:-1}
.mode-switch.right:before{transform:translateX(100%);background:linear-gradient(115deg,#6532ce,#9940cc)}
span{padding:0 14px;color:var(--muted)}
.right span:last-child,.mode-switch:not(.right) span:first-child{color:white}
@media(max-width:480px){.mode-switch{font-size:13px}span{padding:0 9px}}
@media(prefers-reduced-motion:reduce){.mode-switch:before{transition:none}}
</style>

<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from 'vue'
import { Activity, CheckCircle2, AlertCircle, Copy } from '@lucide/vue'
import { LoginRequired, diagnose } from './diagnosis'
const players=ref<string[][][]>([])
const diagnostics=typeof BroadcastChannel==='undefined'?null:new BroadcastChannel('yitai-library-diagnostics')
if(diagnostics) diagnostics.onmessage=event=>{
  if(Array.isArray(event.data)) players.value.push(event.data)
}
function inspect(){
  players.value=[]
  diagnostics?.postMessage('inspect')
}
onMounted(inspect)
onUnmounted(()=>diagnostics?.close())
type Result=Awaited<ReturnType<typeof diagnose>>
const current=ref<Result>(), previous=ref<Result>()
const stage=ref(''), message=ref(''), fallback=ref(false)
async function run(){
  if(stage.value) return
  message.value=''
  fallback.value=false
  try {
    const result=await diagnose(s=>stage.value=s)
    previous.value=current.value
    current.value=result
  } catch (err) {
    current.value=previous.value=undefined
    message.value=err instanceof LoginRequired?'请登录后重新打开网络诊断。':'未完成检测，请保持页面在前台并重新检测。'
  }
  finally {stage.value=''}
}
const report=computed(()=>['一台音乐 · 网络诊断 · 192 kbps',current.value?.title,
  ...current.value?.tips??[],...current.value?.rows.map(r=>[r.name,r.text,r.detail].join(' · '))??[]].join('\n'))
async function copy(){
  try {await navigator.clipboard.writeText(report.value); message.value='报告已复制'}
  catch { fallback.value=true; message.value='请长按下方文字复制报告。' }
}
const comparison=computed(()=>previous.value?.rows.map(old=>{
  const row=current.value?.rows.find(r=>r.name===old.name)
  if(!row) return ''
  if(old.speed && row.speed) return old.name+'　'+old.speed+' → '+row.speed+' kbps'
  return old.text!==row.text ? old.name+'　'+old.text+' → '+row.text : ''
}).filter(Boolean))
</script>
<template>
  <header><img src="/icon-192.png" width="32" height="32" alt="">一台音乐</header>
  <h1>网络诊断</h1>
  <p>用本站的合成音频静音试播，不访问私人歌曲或在线音源。通常约 15 秒，约用 1 MB 流量。请保持页面在前台。</p>
  <section aria-live="polite" :class="stage?'':'tone'+current?.level">
    <Activity v-if="stage || !current" :size="36"/>
    <component v-else :is="current.level?AlertCircle:CheckCircle2" :size="36"/>
    <h2>{{stage ? stage+'…' : current?.title || '这条线路听歌流畅吗？'}}</h2>
    <template v-if="current && !stage">
      <p v-for="tip in current.tips" :key="tip">{{tip}}</p>
    </template>
    <div class="actions">
      <button :disabled="!!stage" @click="run">{{stage?'检测中…':current?'重新检测':'开始检测'}}</button>
      <button v-if="current && !stage" class="copy" @click="copy"><Copy :size="16"/>复制报告</button>
    </div>
    <p v-if="message">{{message}}</p>
    <textarea v-if="fallback" aria-label="诊断报告" readonly :value="report" @focus="($event.target as HTMLTextAreaElement).select()"/>
  </section>
  <article v-if="current && !stage">
    <div v-for="r in current.rows" :key="r.name" class="row">
      <span>{{r.name}}</span><strong :class="'tone'+r.level">{{r.text}}</strong>
    </div>
    <aside v-if="previous">
      <b>上次 → 本次</b>
      <p>{{previous.title.split(' · ')[0]}} → {{current.title.split(' · ')[0]}}</p>
      <p v-for="line in comparison" :key="line">{{line}}</p>
    </aside>
    <details><summary>技术详情</summary>
      <p>连接成功率统计音乐服务、音频开头和中段三次请求中收到 HTTP 响应的比例。收到响应后仍可能下载失败。测试音频 192 kbps，分段速度含等待时间，节点仅在响应提供标识时显示。</p>
      <p v-for="r in current.rows" :key="r.name">{{r.name}}<br>{{r.detail}}</p>
    </details>
  </article>
  <div class="cache-check">
    <h2>私人曲库缓存</h2>
    <p>保留播放器标签页，切歌后点下方按钮更新。传输量只统计本次播放已读取的服务器音频正文，不含预加载、封面和请求头。</p>
    <button class="copy" @click="inspect">刷新缓存状态</button>
    <p v-if="!players.length">{{diagnostics?'等待同一浏览器中的播放器回应。':'浏览器不支持跨标签查询。'}}</p>
    <div v-for="(rows,index) in players" :key="index">
      <h3 v-if="players.length>1">播放器 {{index+1}}</h3>
      <div class="row" v-for="[label,value] in rows" :key="label"><span>{{label}}</span><strong>{{value}}</strong></div>
    </div>
  </div>
  <footer>结果仅保留在本页。切换网络后重新检测可对比上一次结果。</footer>
</template>
<style>
:root{font:15px/1.6 system-ui,sans-serif;background:#f4f6fa;color:#182336;--blue:#304fda}
body{margin:0}main{max-width:560px;margin:auto;padding:32px 18px}
header,.actions,button,.row{display:flex;align-items:center;gap:10px}
header{font-weight:600}h1{margin:22px 0 0;font-size:28px}h2{margin:8px 0;font-size:20px}
p,footer{color:#536177;margin:8px 0}footer{font-size:13px;margin-top:18px}
article,section,.cache-check{background:white;border-radius:20px;padding:20px;margin-top:18px}
section{text-align:center;color:var(--blue);padding:26px 18px}
section p{text-align:left}.actions{justify-content:center;margin-top:20px;flex-wrap:wrap}
button{font:inherit;font-weight:600;cursor:pointer;color:white;border:none;background:var(--blue);padding:11px 22px;border-radius:26px}
button:disabled{opacity:.65;cursor:wait}.copy{background:#edf1ff;color:var(--blue)}
.row{justify-content:space-between;padding:12px 0;border-bottom:1px solid #e2e6ef;flex-wrap:wrap}
.tone0{color:#087451}.tone1{color:#955606}.tone2{color:#b33548}
aside,details{margin-top:18px}summary{cursor:pointer;color:var(--blue)}textarea{width:100%;height:140px}
</style>

<script setup lang="ts">
import { onUnmounted } from 'vue'
import { ChevronDown, AudioLines } from '@lucide/vue'
import LyricsPanel from './LyricsPanel.vue'
import Cover from './Cover.vue'
import { connect, headers } from './api'
import { runLX } from './lx'
import { previewLyrics, type Lyrics } from './lyrics'
import { originLabel, scriptFor, type QueueItem } from './onlineQueue'

const {song,seconds,cachedLyric}=defineProps<{song:QueueItem,seconds:number,cachedLyric?:string}>()
const emit=defineEmits<{close:[],seek:[number],words:[string],loading:[boolean]}>()
const library=connect(false)
const lifetime=new AbortController()
onUnmounted(()=>lifetime.abort())
async function lyrics(id:string):Promise<Lyrics[]>{
  if('vps' in song)return library.lyrics(id)
  if(!cachedLyric && song.online.hasLyrics===false)return []
  emit('loading',true)
  const {signal}=lifetime
  try{
    const {shared,sourceId,track}=song.online
    const scope=shared ? headers['X-Yitai-Account'] : undefined
    const lyric=cachedLyric ?? (await runLX(await scriptFor(song,signal),track,signal,scope,false,'lyric',sourceId)).lyric
    if(!lyric?.trim())return []
    if(!cachedLyric && !signal.aborted)emit('words',lyric)
    const line=previewLyrics(lyric)
    return [{synced:line[0]?.start!==undefined,line}]
  }catch{
    // A missing or unavailable script should still allow manual lyric lookup.
    return []
  }finally{
    if(!signal.aborted)emit('loading',false)
  }
}
</script>

<template>
  <section class="stage" aria-label="正在播放">
    <div class="top">
      <button @click="$emit('close')"><ChevronDown/>收起播放页</button>
      <span>{{originLabel(song)}} · {{'online' in song?song.online.track.quality:'私人曲库'}}</span>
    </div>
    <div class="layout">
      <div class="summary-art">
        <div class="art-frame">
          <div class="disc-art"><AudioLines/></div>
          <Cover v-if="'vps' in song && song.coverArt" :id="song.coverArt" :load="library.cover"/>
        </div>
        <div class="caption">
          <h1>{{song.title}}</h1>
          <p>{{song.artist}}<template v-if="song.album"> · {{song.album}}</template></p>
          <slot/>
        </div>
      </div>
      <div class="words">
        <LyricsPanel prefix="yitai-online:" :admin="false" :song="song" :id="song.id" :seconds="seconds"
          :allow-lookup="'online' in song" @preview="emit('words',$event)" :load="lyrics" @seek="$emit('seek',$event)"/>
      </div>
    </div>
  </section>
</template>

<style scoped>
.stage{background:linear-gradient(128deg,#ebdafc,#f9f2ff 49%,#fff);border:1px solid #dce3f8;border-radius:26px;padding:12px clamp(16px,4vw,50px) 32px}
.top,.layout,.summary-art{display:flex;align-items:center}
.top{justify-content:space-between;color:#485779;font-size:14px}
.layout{gap:6%;padding-top:20px}
.summary-art{width:40%;flex-direction:column;gap:24px;text-align:center}
.art-frame{position:relative;width:min(100%,36dvh);aspect-ratio:1;border-radius:8%;overflow:hidden;display:grid;place-items:center;background:radial-gradient(ellipse at 15% 10%,#f6baf8,transparent 56%),linear-gradient(138deg,#984fda,#511e89 65%,#d58ba2);box-shadow:0 16px 34px #20295a38}
.disc-art{display:grid;place-items:center;width:81%;aspect-ratio:1;border-radius:50%;background:repeating-radial-gradient(circle,transparent 0 2px,#c6cdf516 2px 3px),conic-gradient(#121431,#464a86,#141737,#0e1131,#52568a,#121431);box-shadow:0 4px 12px #11143499}
.disc-art svg{width:35%;height:35%;padding:8%;border-radius:50%;color:white;background:linear-gradient(135deg,#bd72f1,#792cb7)}
.art-frame .cover{position:absolute;inset:0;background:none;width:100%;height:100%;border-radius:0}
.caption{max-width:100%;overflow-wrap:anywhere}
h1{font-size:clamp(21px,3vw,32px);line-height:1.25}
.caption p{margin:8px 0}
.words{min-width:0;flex:1;background:#ffffffb8;padding:20px;border-radius:20px}
.words :deep(.lyrics){height:clamp(240px,54dvh,560px);margin:0}
.words :deep(.verses button[aria-current=true]){background:var(--tint);border-radius:12px}
@media(max-width:700px){
 .stage{padding:6px 12px 12px;border-radius:20px}
 .layout{display:block;padding-top:6px}
 .summary-art{width:100%;flex-direction:row;gap:14px;text-align:left;margin:0 0 15px}
 .art-frame{flex:none;width:clamp(62px,18vw,96px);box-shadow:0 5px 12px #20295a20}
 .caption{min-width:0}
 h1,.caption p{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
 .caption p{font-size:13px;margin:4px 0}
 .words{padding:10px}
 .words :deep(.lyrics){height:clamp(210px,calc(100dvh - 405px),480px)}
}
</style>

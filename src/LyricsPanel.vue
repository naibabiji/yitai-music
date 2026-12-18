<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import LyricSearch from './LyricSearch.vue'
import {api,type Song} from './api'
import {read} from './profile'
import {lyricKey,extension,type Versions} from './library'
import { previewLyrics, activeLine, prepareLyrics, type Verse, type Lyrics } from './lyrics'

const props = defineProps<{
  allowLookup?:boolean
  prefix:string
  song:Song
  admin:boolean
  id: string
  seconds: number
  load: (id: string) => Promise<Lyrics[]>
}>()
defineEmits<{ preview:[string], seek: [time: number] }>()
const lines = shallowRef<Verse[]>([])
const state = ref<'loading' | 'error' | 'ready'>('loading')
const empty=ref(false)
const retry = ref(0)
const viewport = ref<HTMLElement>()
const follow = ref(true)
async function preferred(id:string){
  const key=read<{source:string}>(lyricKey(props.prefix,id)).source
  if(!key||!props.admin)return []
  const versions=await api<Versions>('versions',{id})
  if(key.startsWith('embedded-')){
    const item=versions.embedded?.[Number(key.slice(9))]
    return item?prepareLyrics([item]):[]
  }
  const text=Object.entries(versions.texts).find(([path])=>extension(path)===key)?.[1]
  return text?.trim()?previewLyrics(text):[]
}
const active = computed(() => activeLine(lines.value, props.seconds))
watch([() => props.id, retry], async ([id], _, cleanup) => {
  let stale = false
  cleanup(() => { stale = true })
  state.value = 'loading'
  lines.value = []
  follow.value = true
  try {
    const chosen=await preferred(id).catch(()=>[])
    const result = chosen.length?[]:await props.load(id)
    if (stale) return
    lines.value = chosen.length?chosen:prepareLyrics(result)
    empty.value=!lines.value.length || !!props.allowLookup
    state.value = 'ready'
  } catch {
    if (!stale) state.value = 'error'
  }
}, { immediate: true })

function centerLine() {
  const box = viewport.value
  if (!box || !follow.value) return
  const row = box.querySelector<HTMLElement>('[aria-current="true"]')
  box.scrollTop = row ? row.offsetTop + (row.offsetHeight - box.clientHeight) / 2 : 0
}
watch([active, follow, lines], centerLine, { flush: 'post' })
watch(viewport, (box, _, cleanup) => {
  if (!box) return
  const observer = new ResizeObserver(centerLine)
  observer.observe(box)
  cleanup(() => observer.disconnect())
})
function manualScroll() {
  if (lines.value[0]?.start !== undefined) follow.value = false
}
</script>

<template>
  <section class="lyrics" :class="{lookup:empty,preview:empty&&lines.length}" aria-label="歌词">
    <p v-if="state==='loading'" role="status">正在加载歌词…</p>
    <div v-else-if="state==='error'">
      <p>歌词加载失败</p>
      <button @click="retry++">重新加载歌词</button>
    </div>
    <p v-else-if="!lines.length">暂无歌词</p>
    <template v-else>
      <div ref="viewport" class="verses" tabindex="0" @wheel="manualScroll" @touchmove="manualScroll"
        @keydown.page-up="manualScroll" @keydown.page-down="manualScroll">
        <template v-for="(line,i) in lines" :key="i">
          <p v-if="line.start===undefined">{{ line.value }}</p>
          <button v-else :aria-current="active===i" @click="follow=true;$emit('seek',line.start / 1000)">{{ line.value }}</button>
        </template>
      </div>
      <button v-if="!follow" class="follow" @click="follow=true">回到当前行</button>
    </template>
    <LyricSearch :device-preview="allowLookup" v-if="empty&&state==='ready'" :song="song" :admin="admin"
      @preview="lines=previewLyrics($event);follow=true;$emit('preview',$event)" @saved="empty=false;retry++"/>
  </section>
</template>

<style scoped>
.lyrics{grid-column:1;grid-row:2/8;position:relative;display:grid;place-items:center;width:100%;height:min(60dvh,500px);min-width:0;text-align:center}
.lyrics.lookup{grid-template-rows:auto minmax(0,1fr);gap:6px}
.lyrics.preview{grid-template-rows:minmax(0,1fr) auto}
.preview .follow{bottom:58px}
.verses{position:relative;width:100%;height:100%;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none;padding:8px 8px 40px;mask-image:linear-gradient(transparent,#000 15px,#000 calc(100% - 15px),transparent)}
.verses::-webkit-scrollbar{display:none}
.verses button{-webkit-tap-highlight-color:transparent}
.verses button,.verses p{line-height:1.65;font-size:calc(clamp(16px,2vw,21px) * var(--lyric-scale,1));white-space:pre-wrap;overflow-wrap:anywhere;width:100%;color:#364364;padding:8px 0}
.verses button[aria-current=true],.verses button:hover{color:var(--blue);font-weight:700}
.lyrics>div:not(.verses) button{color:var(--blue);margin:auto}
.follow{position:absolute;bottom:0;padding:0 16px;background:white;border-radius:22px;color:var(--blue);box-shadow:0 4px 14px #2332821c}
@media(max-width:760px){
  .lyrics{margin:auto;height:min(36dvh,380px)}
}
</style>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ArrowDown, ArrowUp, Check, Plus, X } from '@lucide/vue'
import type { Playlist, Song, connect } from './api'

const props=defineProps<{
  client:ReturnType<typeof connect>
  username:string
  song?:Song
  playlist?:Playlist
  tracks:Song[]
  action:string
}>()
const emit=defineEmits<{close:[],saved:[id?:string]}>()
const dialog=ref<HTMLDialogElement>()
const name=ref(props.playlist?.name ?? '')
const tracks=ref(props.tracks.slice())
const query=ref('')
const matches=ref<Song[]>([])
const searched=ref(false)
const selected=ref(new Map<string,Song>())
if (props.song) selected.value.set(props.song.id,props.song)
const picked=computed(()=>Array.from(selected.value.values()))
const review=ref(false)
const more=ref(false)
const searchTerm=ref('')
const results=ref<HTMLElement>()
function toggleSong(item:Song) {
  if (!selected.value.delete(item.id)) selected.value.set(item.id,item)
  if (!selected.value.size) review.value=false
}
async function findSongs(append=false) {
  if (busy.value) return
  busy.value=true
  error.value=''
  const term=append?searchTerm.value:query.value.trim()
  try {
    const batch=await props.client.songs(term,append?matches.value.length:0)
    matches.value=append?matches.value.concat(batch):batch
    more.value=batch.length===100
    searchTerm.value=term
    searched.value=true
    review.value=false
    if (!append) results.value?.scrollTo(0,0)
  } catch {error.value='加载歌曲失败，请重试。'}
  finally {busy.value=false}
}
function pickMore() {
  mode.value='pick'
  review.value=false
  if (!searched.value) findSongs()
}
const choices=ref<Playlist[]>([])
const busy=ref(false), error=ref('')
const mode=ref(props.action)
function editable(item:Playlist) {
  return item.owner===props.username && !item.readonly && !item.smart
}
onMounted(async()=>{
  dialog.value?.showModal()
  if (props.action==='pick') return findSongs()
  if (!props.song) return
  busy.value=true
  try { choices.value=(await props.client.playlists('')).filter(editable) }
  catch { error.value='未能加载歌单，请关闭后重试。' }
  finally { busy.value=false }
})
function move(i:number,delta:number) {
  const [song]=tracks.value.splice(i,1)
  tracks.value.splice(i+delta,0,song)
}
async function save(target?:Playlist) {
  if (busy.value) return
  const list=props.playlist
  const client=props.client
  busy.value=true
  error.value=''
  try {
    const ids=picked.value.map(item=>item.id)
    if (mode.value==='pick' && list) await client.addSongs(list.id,ids)
    else if (target) await client.addSongs(target.id,ids)
    else if (!list) await client.createPlaylist(name.value.trim(),ids)
    else if (mode.value==='delete') await client.deletePlaylist(list.id)
    else if (mode.value==='rename') await client.renamePlaylist(list.id,name.value.trim())
    else await client.replaceTracks(list,props.tracks,tracks.value)
    emit('saved',mode.value==='delete'?undefined:(target ?? list)?.id)
  } catch (e) {
    error.value=e instanceof Error && e.message==='changed'?'歌单已变化或曲目不完整，请重新打开歌单。':'操作未确认，请刷新歌单检查结果和编辑权限。'
  } finally { busy.value=false }
}
</script>

<template>
  <dialog ref="dialog" :class="{picking:mode==='pick'}" aria-labelledby="list-title" @cancel.prevent="!busy && emit('close')">
    <div class="bar">
      <h2 id="list-title">{{ mode==='pick'?'添加歌曲':mode==='add'?'添加到歌单':mode==='delete'?'删除歌单':mode==='rename'?'重命名歌单':mode==='order'?'整理歌曲':'新建歌单' }}</h2>
      <button aria-label="关闭歌单操作" :disabled="busy" @click="emit('close')"><X/></button>
    </div>
    <p v-if="playlist">{{ playlist.name }}</p>
    <p v-else-if="song && mode!=='pick'">{{ picked.length===1 ? picked[0].title : '已选 '+picked.length+' 首' }}</p>
    <p role="alert" v-if="error">{{ error }}</p>
    <fieldset :disabled="busy">
      <template v-if="mode==='pick'">
        <form class="bar" @submit.prevent="findSongs()">
          <input aria-label="查找歌曲" placeholder="搜索歌曲、歌手或专辑" type="search" v-model="query">
          <button>查找</button>
        </form>
        <div class="results" ref="results">
          <button class="choice" v-for="item in review ? picked : matches" :key="item.id"
            :aria-pressed="selected.has(item.id)" @click="toggleSong(item)">
            <span class="info"><strong>{{ item.title }}</strong><small>{{ item.artist }} · {{ item.album }}</small></span>
            <Check v-if="selected.has(item.id)"/><Plus v-else/>
          </button>
          <p v-if="!review && searched && !matches.length">没有找到歌曲。</p>
          <button class="more" v-if="!review && more" @click="findSongs(true)">加载更多</button>
          <p v-if="busy && !searched">正在加载…</p>
        </div>
        <div class="bar actions">
          <button :disabled="!picked.length" @click="review=!review">{{ review?'返回选歌':'已选 '+picked.length+' 首' }}</button>
          <button class="primary" :disabled="!picked.length" @click="playlist ? save() : mode='add'">
            {{ playlist ? '添加 '+picked.length+' 首' : '选择歌单' }}
          </button>
        </div>
      </template>
      <template v-else-if="mode==='add'">
        <div class="bar"><button @click="pickMore">再选歌曲</button>
        <button class="create" @click="mode='create'">＋ 新建歌单</button></div>
        <button class="choice" v-for="item in choices" :key="item.id" @click="save(item)">{{ item.name }} <small>{{ item.songCount }} 首</small></button>
        <p v-if="!choices.length && !busy && !error">还没有可编辑的歌单。</p>
      </template>
      <template v-else-if="mode==='delete'">
        <p>确定删除这个歌单？歌曲文件和当前播放队列都会保留。</p>
        <button class="primary" @click="save()">确认删除歌单</button>
      </template>
      <template v-else-if="mode==='order'">
        <div class="bar" v-for="(track,i) in tracks" :key="i">
          <span class="info"><strong>{{ i+1 }}. {{ track.title }}</strong><small>{{ track.artist }}</small></span>
          <button aria-label="上移" :disabled="!i" @click="move(i,-1)"><ArrowUp/></button>
          <button aria-label="下移" :disabled="i===tracks.length-1" @click="move(i,1)"><ArrowDown/></button>
          <button aria-label="移出歌单" @click="tracks.splice(i,1)"><X/></button>
        </div>
        <p v-if="!tracks.length">保存后歌单将为空，歌曲文件会保留。</p>
        <button class="primary" @click="save()">保存曲目</button>
      </template>
      <form v-else @submit.prevent="save()">
        <input aria-label="歌单名称" placeholder="输入歌单名称" v-model="name" required autofocus>
        <button class="primary" :disabled="!name.trim()">{{ mode==='rename'?'保存名称':song?'创建并添加':'创建歌单' }}</button>
      </form>
    </fieldset>
  </dialog>
</template>

<style scoped>
dialog{width:min(460px,94vw);max-height:85dvh;border:0;border-radius:20px;color:inherit;padding:18px 22px;overflow-wrap:anywhere}
dialog.picking{display:flex;flex-direction:column;height:min(680px,85dvh)}
.picking fieldset{display:flex;flex-direction:column;min-height:0;flex:1}
.picking .bar{flex:none}
.results{flex:1;overflow:auto;overscroll-behavior:contain}
.actions{border-top:1px solid var(--line);padding-top:10px}
.actions .primary,.bar .create{margin:0}
.choice[aria-pressed=true]{color:var(--blue)}
.choice svg{flex:none}
dialog::backdrop{background:#14214066}
fieldset,h2{border:0;margin:0;padding:0;min-width:0}
h2{font-size:20px}
.bar,.choice{display:flex;align-items:center;min-height:52px}
.bar>:first-child{margin-right:auto}
.choice{justify-content:space-between;width:100%;border-bottom:1px solid var(--line);text-align:left}
.choice small{flex:none}
input{width:100%;border:1px solid var(--line);padding:12px;border-radius:10px;font-size:16px}
.primary,.create{margin:14px 0 0 auto}
.create{color:var(--blue);margin:0}
p{margin:8px 0 14px}
</style>

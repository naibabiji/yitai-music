<script setup lang="ts">
import {ref,computed,watch,onUnmounted,nextTick} from 'vue'
import {ArrowLeft,ArrowUpDown,ArrowUp,ArrowDown,ChevronRight,ChevronDown,Folder,FolderOpen,
 FolderPlus,FolderInput,Music2,Trash2,Upload,RefreshCw,Search,ScanLine,Play,Pause,X,HardDrive} from '@lucide/vue'
import {api} from './api'
import {bytes,message,scanLibrary,type Entry,type Library} from './library'
import FolderPicker from './FolderPicker.vue'
import ManageLyrics from './ManageLyrics.vue'
import UploadSongs from './UploadSongs.vue'

const props=defineProps<{active:boolean,prefix:string,title?:string,playing:boolean}>()
const emit=defineEmits<{leave:[],toggle:[],refresh:[]}>()
const library=ref<Library>()
const status=ref(''),query=ref(''),busy=ref(false),loading=ref(false),page=ref(1)
const errors=ref<string[]>([])
const filter=ref<string|null>(null),destination=ref<string|null>(null)
const expanded=ref(new Set(['']))
const selection=ref(new Map<string,Entry>())
const marked=computed(()=>!!library.value?.files.length && library.value.files.every(item=>selection.value.has(item.path)))
const locked=computed(()=>loading.value||busy.value)
const scroller=ref<HTMLElement>()
const dialog=ref<HTMLDialogElement>()
const lyricSong=ref<Entry>()
const action=ref<'移动文件夹'|'删除文件夹'|'重命名歌曲'|'重命名文件夹'|'管理歌词'|'上传歌曲'|'移动歌曲'|'新建文件夹'|'删除歌曲'>()
const missing=ref(false),withLyrics=ref(false),deleting=ref<Entry[]>([])
const renamed=ref<Entry>()
const name=ref(''),folderError=ref('')
const columns={name:'文件名',size:'大小',modified:'修改时间'}
const sort=ref<keyof typeof columns>('name'),desc=ref(false)
const date=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
const numbered=computed(()=>{
  const end=Math.min(library.value?.pages??1,Math.max(5,page.value+2))
  return Array.from({length:Math.min(5,end)},(_,i)=>Math.max(1,end-4)+i)
})
const base=(path:string)=>path.split('/').at(-1)!
const parent=(path:string)=>path.slice(0,Math.max(path.lastIndexOf('/'),0))
const crumbs=computed(()=>filter.value?.split('/').filter(Boolean).map((part,i,all)=>({part,path:all.slice(0,i+1).join('/')}))??[])
const children=computed(()=>{
  const result=new Map<string,string[]>()
  for(const dir of library.value?.dirs??[]){
    const key=parent(dir)
    if(!result.has(key))result.set(key,[])
    result.get(key)!.push(dir)
  }
  return result
})
const tree=computed(()=>{
  const rows=[{path:'',depth:0}]
  function walk(dir:string,depth:number){
    if(!expanded.value.has(dir))return
    for(const path of children.value.get(dir)??[]){
      rows.push({path,depth})
      walk(path,depth+1)
    }
  }
  walk('',1)
  return rows
})
function branch(dir:string){
  if(expanded.value.has(dir))expanded.value.delete(dir)
  else expanded.value.add(dir)
}
function navigate(dir:string|null){
  if(locked.value)return
  let folder=dir
  while(folder){expanded.value.add(folder);folder=parent(folder)}
  expanded.value.add('')
  query.value=''
  filter.value=dir
  reset()
}
function toggle(item:Entry,on:boolean){
  if(on)selection.value.set(item.path,item)
  else selection.value.delete(item.path)
}
function selectPage(){
  const on=!marked.value
  library.value?.files.forEach(item=>toggle(item,on))
}
let request=0,timer:number|undefined,hold:number|undefined
function release(){clearTimeout(hold)}
let pressed:Entry|undefined
function clickName(item:Entry){
  if(pressed!==item)toggle(item,!selection.value.has(item.path))
  pressed=undefined
}
function press(event:PointerEvent,item:Entry){
  pressed=undefined
  release()
  if(event.pointerType==='mouse'||locked.value)return
  if((event.target as HTMLElement).closest('input,.danger,.lyric-btn'))return
  hold=window.setTimeout(()=>{pressed=item;toggle(item,true)},500)
}
onUnmounted(()=>{clearTimeout(timer);release()})
async function list(number=page.value){
  release()
  const ticket=++request
  loading.value=true
  try{
    const result=await api<Library>('files',{missing:missing.value,dir:filter.value,query:query.value,page:number,sort:sort.value,desc:desc.value})
    if(ticket!==request)return
    library.value=result
    page.value=result.page
  }catch(e){
    if(ticket!==request)return
    library.value=undefined
    selection.value.clear()
    errors.value=[message(e)]
  }
  finally{if(ticket===request)loading.value=false}
}
function turn(n:number){
  if(scroller.value)scroller.value.scrollTop=0
  void list(n)
}
function reset(){
  clearTimeout(timer)
  selection.value.clear()
  errors.value=[]
  status.value=''
  turn(1)
}
function search(){
  clearTimeout(timer)
  request++
  loading.value=true
  selection.value.clear()
  timer=window.setTimeout(reset,250)
}
function order(key:keyof typeof columns){
  desc.value=sort.value===key?!desc.value:false
  sort.value=key
  turn(1)
}
function jump(e:Event){turn(Number(new FormData(e.target as HTMLFormElement).get('jump')))}
watch(()=>props.active,async active=>{
  if(!active){dialog.value?.close();return}
  if(!busy.value)void list()
  await nextTick()
  scroller.value?.focus({preventScroll:true})
},{immediate:true})
function open(task:NonNullable<typeof action.value>){
  name.value=folderError.value=''
  destination.value=null
  if(task==='重命名歌曲'){
    renamed.value=Array.from(selection.value.values())[0]
    name.value=base(renamed.value.path).replace(/\.[^.]+$/,'')
  }
  if(task==='重命名文件夹')name.value=base(filter.value!)
  action.value=task
  dialog.value?.showModal()
}
type Preview={songs:number,folders:number,files:number,size:number,version:string}
const preview=ref<Preview>()
const targets=computed(()=>library.value?.dirs.filter(dir=>dir!==filter.value && !dir.startsWith(filter.value+'/'))??[])
async function previewDelete(){
  if(!filter.value || locked.value)return
  preview.value=undefined
  open('删除文件夹')
  busy.value=true
  try{preview.value=await api<Preview>('folderPreview',{folder:filter.value})}
  catch(e){folderError.value=message(e)}
  finally{busy.value=false}
}
async function editFolder(remove:boolean){
  const folder=filter.value
  if(!folder||locked.value)return
  if(remove){
    if(!preview.value || !confirm('最后确认：永久删除「'+folder+'」及其全部内容？此操作无法撤销。'))return
  }else if(destination.value===null)return
  busy.value=true
  try{
    let target=parent(folder)
    if(remove)await api('deleteFolder',{folder,version:preview.value!.version})
    else target=await api<string>('moveFolder',{folder,dir:destination.value})
    dialog.value?.close()
    selection.value.clear()
    expanded.value.delete(folder)
    expanded.value.add(target)
    filter.value=target
    page.value=1
    query.value=''
    busy.value=false
    await batch('scan')
    status.value=(remove?'已删除 '+folder:'已移动至 '+target)+'。'+status.value
  }catch(e){
    folderError.value=message(e)
    if(remove)preview.value=undefined
  }finally{busy.value=false}
}
function addDir(dir:string){library.value?.dirs.push(dir)}
async function create(){
  if(!name.value.trim()||busy.value)return
  busy.value=true
  try{
    const dir=await api<string>('folder',{parent:filter.value??'',name:name.value.trim()})
    addDir(dir)
    dialog.value?.close()
    busy.value=false
    navigate(dir)
  }catch(e){folderError.value=message(e)}
  finally{busy.value=false}
}
async function rename(){
  if(busy.value||!name.value.trim())return
  busy.value=true
  const folder=action.value==='重命名文件夹'
  try{
    const target=await api<string>('rename',{name:name.value.trim(),...(folder?{folder:filter.value}:{file:renamed.value})})
    dialog.value?.close()
    selection.value.clear()
    if(folder){
      expanded.value.delete(filter.value!)
      expanded.value.add(target)
      filter.value=target
    }
    query.value=''
    page.value=1
    busy.value=false
    await batch('scan')
    status.value='已重命名为 '+target+'。'+status.value
  }catch(e){folderError.value=message(e)}
  finally{busy.value=false}
}
async function refresh(){
  await list()
  emit('refresh')
}
async function batch(operation:'move'|'delete'|'scan',items:Entry[]=[]){
  if(busy.value || (operation==='move' && destination.value===null))return
  const dir=destination.value,deleteLyrics=withLyrics.value
  dialog.value?.close()
  busy.value=true
  errors.value=[]
  let count=0
  const label=operation==='delete'?'删除':'移动'
  try{
    for(const item of items){
      status.value='正在'+label+' · '+item.path
      try{
        await api(operation,operation==='move'?{file:item,dir}:{...item,deleteLyrics})
        selection.value.delete(item.path)
        count++
      }catch(e){errors.value.push(item.path+' · '+message(e))}
    }
    const summary=items.length?'已'+label+' '+count+' / '+items.length+' 首'+(operation==='move'?'到 '+(dir||'曲库根目录'):'')+'。':''
    status.value=summary
    if(count||operation==='scan'||operation==='delete'&&deleteLyrics){
      status.value=summary+'正在扫描曲库…'
      let result=''
      try{result=await scanLibrary()}
      catch(e){errors.value.push(message(e))}
      await refresh()
      status.value=summary+result
    }
  }finally{busy.value=false}
}
function confirmDelete(items:Entry[]){
  deleting.value=items
  withLyrics.value=false
  open('删除歌曲')
}
function remove(item:Entry){
  if(item.lyrics?.length){confirmDelete([item]);return}
  withLyrics.value=false
  if(confirm('确定从服务器永久删除「'+item.path+'」？此操作无法撤销，外置歌词会保留。'))void batch('delete',[item])
}
</script>

<template>
  <main class="manager" :data-active="active" :class="{selecting:selection.size>0}" aria-label="曲库管理">
    <div class="bar">
      <button class="return" @click="emit('leave')"><ArrowLeft/>返回播放器</button>
      <h1>曲库管理</h1>
      <button v-if="title" class="playing" :aria-label="playing?'暂停歌曲':'继续播放'" @click="emit('toggle')">
        <component :is="playing?Pause:Play"/><span>{{title}}</span>
      </button>
      <label class="lookup"><Search/><input type="search" v-model="query" :disabled="busy" @input="search" placeholder="搜索文件名或路径" aria-label="搜索文件"></label>
    </div>
    <div class="desk">
      <aside>
        <button class="tree-name" :class="{chosen:filter===null}" :disabled="locked" @click="navigate(null)"><Music2/>全部歌曲</button>
        <h2>文件夹</h2>
        <div class="branches">
          <div class="branch" v-for="node in tree" :key="node.path" :style="{paddingLeft:node.depth*15+'px'}">
            <button v-if="children.has(node.path)" class="arrow" :aria-expanded="expanded.has(node.path)"
              :aria-label="(expanded.has(node.path)?'折叠 ':'展开 ')+(node.path||'曲库根目录')" @click="branch(node.path)">
              <component :is="expanded.has(node.path)?ChevronDown:ChevronRight"/>
            </button><i v-else></i>
            <button class="tree-name" :class="{chosen:filter===node.path}" :disabled="locked" :title="node.path" @click="navigate(node.path)">
              <component :is="filter===node.path?FolderOpen:Folder"/><span>{{base(node.path)||'曲库根目录'}}</span>
            </button>
          </div>
        </div>
        <div v-if="library" class="storage"><HardDrive/> 共 {{library.count}} 首
          <small>已占用 {{bytes(library.size)}}</small><small>可用空间 {{bytes(library.free)}}</small>
        </div>
      </aside>
      <div class="work">
        <div class="toolbar">
          <button class="primary" :disabled="busy" @click="open('上传歌曲')"><Upload/>上传歌曲</button>
          <button :disabled="locked" @click="open('新建文件夹')"><FolderPlus/>新建文件夹</button>
          <div class="actions">
            <strong v-if="selection.size">已选 {{selection.size}} 首</strong>
            <button v-if="selection.size===1" :disabled="locked" @click="open('重命名歌曲')">重命名</button>
            <button :disabled="locked||!selection.size" @click="open('移动歌曲')"><FolderInput/>移动</button>
            <button class="danger" :disabled="locked||!selection.size" @click="confirmDelete(Array.from(selection.values()))"><Trash2/>批量删除</button>
            <button v-if="selection.size" aria-label="取消选择" :disabled="busy" @click="selection.clear()"><X/></button>
          </div>
          <button class="scan" :disabled="locked" @click="batch('scan')"><ScanLine/>扫描曲库</button>
          <button title="刷新文件" aria-label="刷新文件" :disabled="locked" @click="errors=[];status='';list()"><RefreshCw/></button>
        </div>
        <div class="crumbs">
          <button :disabled="locked" @click="navigate(null)">全部歌曲</button>
          <template v-if="filter!==null">
            <ChevronRight/><button :disabled="locked" @click="navigate('')">曲库根目录</button>
            <template v-for="part in crumbs" :key="part.path"><ChevronRight/><button :disabled="locked" @click="navigate(part.path)">{{part.part}}</button></template>
          </template>
          <button v-if="filter" :disabled="locked||!library" @click="open('重命名文件夹')">重命名文件夹</button>
          <label class="missing"><input type="checkbox" v-model="missing" :disabled="locked" @change="reset">仅看缺词</label>
        </div>
        <div v-if="filter" class="folder-actions">
          <button :disabled="locked||!library" @click="open('移动文件夹')"><FolderInput/>移动文件夹</button>
          <button class="danger" :disabled="locked||!library" @click="previewDelete"><Trash2/>删除文件夹</button>
        </div>
        <div class="messages" v-if="status||errors.length">
          <p role="status">{{status}}</p>
          <p v-for="(error,i) in errors" :key="i" role="alert">{{error}}</p>
        </div>
        <div class="scroll" tabindex="-1" ref="scroller" :aria-busy="loading">
          <div class="mobile-folders" v-if="!query">
            <button v-for="dir in (filter===null?['']:children.get(filter))" :key="dir" :disabled="locked" @click="navigate(dir)">
              <Folder/><span>{{base(dir)||'曲库根目录'}}</span><ChevronRight/>
            </button>
          </div>
          <div class="grid headings">
            <label><input type="checkbox" :disabled="locked||!library?.files.length" :checked="marked" aria-label="本页全选" @change="selectPage"><span>本页全选</span></label>
            <button v-for="(text,key) in columns" :key="key" :disabled="locked" @click="order(key)">
              {{text}}<component :is="sort===key?(desc?ArrowDown:ArrowUp):ArrowUpDown"/>
            </button>
            <span>歌词</span><span>操作</span>
          </div>
          <button v-if="!library && !loading" @click="errors=[];list()">重新加载文件</button>
          <p class="empty" v-else-if="!library?.files.length">{{loading?'加载中…':missing?'未列出缺词歌曲':query?'没有匹配的歌曲':'此位置还没有歌曲'}}</p>
          <div class="grid file" v-for="item in loading ? [] : library?.files" :key="item.path" :class="{chosen:selection.has(item.path)}"
            @pointerdown="press($event,item)" @pointermove="release" @pointerup="release" @pointercancel="release" @contextmenu.prevent>
            <input type="checkbox" :aria-label="'选择 '+item.path" :checked="selection.has(item.path)" :disabled="locked" @change="toggle(item,!selection.has(item.path))">
            <button class="file-name" :title="item.path" :disabled="locked" @click="clickName(item)">
              <Music2/><span>{{base(item.path)}}<small v-if="filter===null">{{parent(item.path)||'曲库根目录'}}</small></span>
            </button>
            <span class="size">{{bytes(item.size)}}</span>
            <time>{{date.format(item.modified)}}</time>
            <button class="lyric-btn" :title="item.lyrics?.length?'管理歌词 · '+item.lyrics.map(f=>base(f.path)).join('、'):'管理歌词'" :disabled="locked" :aria-label="'管理歌词 '+item.path" @click="lyricSong=item;open('管理歌词')">{{item.kind||'歌词'}}</button>
            <button class="danger" :disabled="locked" aria-label="删除" title="删除" @click="remove(item)"><Trash2/></button>
          </div>
        </div>
        <div class="pages" v-if="library">
          <span>共 {{library.total}} 首</span>
          <template v-if="library.pages>1">
            <button :disabled="locked||page===1" @click="turn(page-1)">上一页</button>
            <button class="numbered" v-for="n in numbered" :key="n" :class="{chosen:n===page}" :disabled="locked" @click="turn(n)">{{n}}</button>
            <form @submit.prevent="jump">
              <input type="number" aria-label="页码" name="jump" :key="page" :value="page" min="1" :max="library.pages" required>
              / {{library.pages}} <button :disabled="locked">跳转</button>
            </form>
            <button :disabled="locked||page===library.pages" @click="turn(page+1)">下一页</button>
          </template>
          <small v-else>已占用 {{bytes(library.size)}} · 可用 {{bytes(library.free)}}</small>
        </div>
      </div>
    </div>
    <dialog ref="dialog" aria-labelledby="task-title" @close="action=undefined">
      <div class="modal-title"><h2 id="task-title">{{action}}</h2><button aria-label="关闭" @click="dialog?.close()"><X/></button></div>
      <ManageLyrics :prefix="prefix" v-if="action==='管理歌词'&&lyricSong" :song="lyricSong" @changed="status=$event;dialog?.close();refresh()"/>
      <div v-show="action==='上传歌曲'"><UploadSongs :active="action==='上传歌曲'" :folder="filter??''" @refresh="refresh"/></div>
      <form v-if="action==='重命名歌曲'||action==='重命名文件夹'" @submit.prevent="rename">
        <p>{{action==='重命名歌曲'?renamed?.path:filter}}</p>
        <input aria-label="新名称" v-model="name" required>
        <p>{{action==='重命名歌曲'?'只填文件名，无需扩展名。同名歌词一起改名，歌曲标签不变。':'保留文件夹内全部内容。'}} 使用旧路径的外部歌单可能需要更新。</p>
        <p role="alert" v-if="folderError">{{folderError}}</p>
        <button class="primary" :disabled="busy||!name.trim()">确认重命名</button>
      </form>
      <form v-if="action==='新建文件夹'" @submit.prevent="create">
        <p>创建位置 · {{filter||'曲库根目录'}}</p>
        <input v-model="name" required aria-label="新文件夹名称" placeholder="输入文件夹名称">
        <p role="alert" v-if="folderError">{{folderError}}</p>
        <button class="primary" :disabled="busy||!name.trim()">创建</button>
      </form>
      <template v-if="action==='移动文件夹'||action==='删除文件夹'">
        <p>当前文件夹 · {{filter}}</p>
        <template v-if="action==='移动文件夹'">
          <FolderPicker v-model="destination" label="移动到" :dirs="targets" :disabled="locked" @created="addDir"/>
          <p>整个文件夹将一起移动，不合并同名目录。移动后请检查目录授权和外部歌单。</p>
          <button class="primary" :disabled="locked||destination===null||destination===parent(filter!)" @click="editFolder(false)">确认移动</button>
        </template>
        <template v-else-if="preview">
          <p>{{preview.folders}} 个子文件夹 · {{preview.files}} 个文件（含 {{preview.songs}} 首歌曲）· {{bytes(preview.size)}}</p>
          <p>将从服务器永久删除整个文件夹，包括歌词、封面、隐藏文件及其他内容。所有用户都会受到影响，无法撤销。</p>
          <div class="confirm"><button autofocus :disabled="busy" @click="dialog?.close()">取消</button>
            <button class="erase" :disabled="busy" @click="editFolder(true)">永久删除文件夹</button>
          </div>
        </template>
        <p v-else-if="busy">正在核对文件夹内容…</p>
        <p v-if="folderError" role="alert">{{folderError}}</p>
        <button v-if="folderError&&action==='删除文件夹'" :disabled="busy" @click="previewDelete">重新核对</button>
      </template>
      <template v-if="action==='移动歌曲'">
        <FolderPicker v-model="destination" label="移动到" :dirs="library?.dirs??[]" :disabled="locked" @created="addDir"/>
        <p>同名 LRC 和 TXT 随歌曲移动，封面保留原处。重名或共用歌词时跳过。</p>
        <button class="primary" :disabled="locked||destination===null" @click="batch('move',Array.from(selection.values()))">移动 {{selection.size}} 首</button>
      </template>
      <template v-if="action==='删除歌曲'">
        <p>以下 {{deleting.length}} 首歌曲将从服务器永久删除，无法撤销。</p>
        <label v-if="deleting.some(f=>f.lyrics?.length)"><input type="checkbox" v-model="withLyrics">同时永久删除以下关联歌词</label>
        <ul><li v-for="item in deleting" :key="item.path">{{item.path}}
          <small v-for="lyric in item.lyrics" :key="lyric.path">{{withLyrics?'删除':'保留'}} · {{lyric.path}}</small>
        </li></ul>
        <div class="confirm"><button autofocus @click="dialog?.close()">取消</button>
          <button class="erase" :disabled="locked" @click="batch('delete',deleting)">确认永久删除 {{deleting.length}} 首</button>
        </div>
      </template>
    </dialog>
  </main>
</template>
<style scoped>
.manager{position:fixed;inset:0;z-index:50;background:var(--canvas);display:grid;grid-template-rows:auto minmax(0,1fr);font-size:14px}
.bar,.desk,.toolbar,.actions,.crumbs,.branch,.pages,.pages form,.lookup,.modal-title,.confirm{display:flex;align-items:center;gap:12px}
.bar,.toolbar,.pages,.headings,.file,.crumbs,.mobile-folders button{border-bottom:1px solid var(--line)}
.bar,.work,.headings,dialog{background:var(--paper)}
.bar{height:74px;padding:0 2.5vw;gap:24px}
h1{font-size:21px;white-space:nowrap}
.return{color:var(--blue);border-right:1px solid var(--line);padding-right:22px}
.lookup{position:relative;width:min(34vw,420px);margin-left:auto}
.lookup svg{position:absolute;left:12px;color:var(--muted)}
.lookup input[type=search]{padding:11px 12px 11px 39px;background:var(--canvas);border:0}
.playing{min-width:0;color:var(--muted);max-width:26vw}
.playing span,.tree-name span,.file-name span,.mobile-folders span,.file-name small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk{align-items:stretch;gap:0;min-height:0}
aside{width:clamp(220px,20vw,300px);display:flex;flex-direction:column;padding:18px 14px;border-right:1px solid var(--line)}
aside h2{font-size:12px;font-weight:600;color:var(--muted);margin:28px 12px 8px;letter-spacing:.12em}
.branches{overflow:auto;flex:1}
.branch{gap:0}
.arrow,.branch i{min-width:26px;width:26px;flex:none}
.tree-name{justify-content:start;min-width:90px;padding:0 10px;flex:1}
aside>.tree-name{flex:none}
.manager button{border-radius:8px;gap:7px;white-space:nowrap}
.manager svg{width:17px;height:17px;flex:none}
.chosen,.manager button:not(.primary,.erase):hover:not(:disabled){color:var(--blue);background:var(--tint)}
.storage{border-top:1px solid var(--line);padding:18px 10px 0;line-height:1.8}
.storage svg{vertical-align:middle;color:var(--blue);margin-right:5px}
.work{display:flex;flex-direction:column;min-width:0;flex:1;padding:0 clamp(12px,2vw,34px)}
.toolbar{padding:14px 0;flex-wrap:wrap}
.toolbar button:not(.primary){padding:0 10px}
.toolbar,.actions{gap:6px}
.scan{margin-left:auto}
.danger{color:var(--danger)}
.folder-actions{display:flex;gap:18px;padding:0 12px;flex-wrap:wrap;border-bottom:1px solid var(--line)}
.folder-actions button{min-height:40px;font-size:14px;gap:5px}
.crumbs{gap:4px;color:var(--muted);overflow:auto;flex:none}
.crumbs button{min-width:max-content;padding:0 6px}
.missing{display:flex;align-items:center;gap:5px;margin-left:auto;white-space:nowrap;cursor:pointer}
.crumbs button:last-of-type{color:var(--blue);font-weight:600}
.messages{overflow:auto;max-height:14vh;overflow-wrap:anywhere;font-size:13px;line-height:1.8}
.scroll{min-height:0;flex:1;overflow:auto;outline:none;overscroll-behavior:contain}
.lyric-btn{color:var(--blue);font-size:12px}
.grid{display:grid;grid-template-columns:42px minmax(0,1fr) 13% 21% 72px 60px;align-items:center;min-height:60px;padding:4px 6px}
.grid input{margin:0}
.headings{position:sticky;top:0;z-index:1;min-height:44px;font-size:13px;color:var(--muted)}
.headings button,.file-name{justify-content:start}
.headings label span,.mobile-folders,.pages small{display:none}
.file:hover{background:var(--canvas)}
.file-name{min-width:0;text-align:left;padding-right:8px}
.file-name svg{color:var(--blue);margin-right:5px}
.file-name small{margin-top:4px;font-size:12px}
.file time,.size{font-size:13px;color:var(--muted)}
.file .danger,.headings>span{text-align:center}
.empty{text-align:center;padding:12vh 0}
.pages{border-top:1px solid var(--line);gap:8px;padding:10px 0 max(10px,env(safe-area-inset-bottom));font-size:13px}
.pages span{margin-right:auto}
.pages button{min-width:32px;padding:0 5px}
.pages form{gap:6px}
.pages input[type=number]{width:58px;padding:7px;text-align:center}
dialog{width:min(450px,94vw);max-height:88dvh;border:0;padding:22px;border-radius:18px;color:inherit;overflow-wrap:anywhere}
dialog::backdrop{background:#10182b66}
.modal-title,.confirm{justify-content:space-between}
.modal-title h2{font-size:20px;margin:0}
dialog p{margin:12px 0}
dialog form .primary{margin:14px 0 0 auto}
dialog ul{max-height:34vh;overflow:auto;padding-left:20px;line-height:1.8}
.erase{background:#b33548;color:white;padding:0 14px}
@media(max-width:1000px){
 .numbered{display:none}
 .toolbar,.actions{gap:2px}
 .toolbar button:not(.primary){padding:0 5px}
 .toolbar .primary{padding:0 10px}
 .bar{gap:14px}
 .grid{grid-template-columns:34px minmax(0,1fr) 14% 23% 64px 44px}
}
@media(max-width:840px){
 aside,.playing span,.headings>span{display:none}
 .bar{flex-wrap:wrap;height:auto;padding:8px 12px;gap:4px 12px}
 .return{padding-right:12px}
 h1{font-size:18px}
 .lookup{width:100%;order:3}
 .playing{margin-left:auto}
 .toolbar{padding:6px 0;justify-content:space-between;font-size:13px}
 .toolbar button{min-width:32px;gap:4px}
 .toolbar button:not(.primary){padding:0 3px}
 .toolbar .scan{margin-left:0}
 .actions{display:none}
 .selecting .actions{position:fixed;font-size:12px;bottom:0;left:0;right:0;z-index:3;display:flex;justify-content:space-evenly;background:var(--paper);border-top:1px solid var(--line);padding:6px 0 calc(6px + env(safe-area-inset-bottom))}
 .selecting{padding-bottom:calc(56px + env(safe-area-inset-bottom))}
 .mobile-folders{display:block}
 .mobile-folders button{justify-content:start;width:100%;min-height:48px;color:var(--blue)}
 .mobile-folders svg:last-child{margin-left:auto}
 .grid{grid-template-columns:30px minmax(0,1fr) 58px 42px;grid-template-rows:auto auto;padding:8px 0}
 .headings{display:flex;justify-content:space-between;padding:0;font-size:12px}
 .headings label,.headings label span{display:flex;align-items:center;gap:4px}
 .headings button{gap:2px}
 .headings button svg{width:13px}
 .file{position:relative;user-select:none;-webkit-touch-callout:none}
 .file input,.file .danger{grid-row:1/3}
 .lyric-btn{grid-column:3;grid-row:1/3;font-size:11px}
 .file .danger{grid-column:4}
 .file-name{grid-column:2;min-height:28px}
 .file-name svg{display:none}
 .file-name small{margin:0}
 .file .size{grid-column:2;grid-row:2}
 .file time{grid-column:2;grid-row:2;text-align:right}
 .file time,.file .size{font-size:11px}
 .pages{gap:3px;padding:4px 0 max(4px,env(safe-area-inset-bottom))}
 .pages small{display:block;font-size:11px}
 .pages input[type=number]{width:44px;padding-inline:1px}
 .pages form{gap:3px}
 .pages button{padding:0 2px}
 .pages span{font-size:12px}
}
@media(max-width:370px){
 .actions button:not([aria-label]) svg,.toolbar>button:not(:last-child) svg{display:none}
 .toolbar .primary{padding:0 7px}
 .pages small{max-width:65%;text-align:right}
}
@media(max-height:480px){
 .bar{flex-wrap:nowrap;padding:2px 10px}
 .lookup{max-width:38vw}
 .toolbar,.pages{padding:0}
}
</style>

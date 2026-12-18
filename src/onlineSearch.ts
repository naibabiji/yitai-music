import { ref, computed } from 'vue'
import { api, connect } from './api'
import { libraryTrack } from './onlineQueue'
import type { CatalogSong } from './lxCatalog'

export const directories=['kw','kg','wy'] as const
type Directory=typeof directories[number]
export type Item=Extract<CatalogSong,{source:Directory}> & {duration:number}
type List={id:string,name:string,count:number}
type Result={songs:Item[],lists:List[],more:boolean}
export const tabs={all:'综合',vps:'私人曲库',kw:'酷我',kg:'酷狗',wy:'网易云',lists:'歌单'}
type Group={
  source:Exclude<keyof typeof tabs,'all'>
  songs:(Item|ReturnType<typeof libraryTrack>)[]
  lists:List[]
  page:number
  more:boolean
  loading:boolean
  error:string
}

export function useOnlineSearch(){
  const library=connect()
  const active=ref<keyof typeof tabs>('all')
  const groups=ref<Group[]>([])
  const detail=ref<{list:List,songs:Item[]}>()
  const submitted=ref('')
  const empty=ref(false)
  const visible=computed(()=>groups.value.filter(g=>active.value==='all'||active.value===g.source))
  const results=computed(()=>detail.value?.songs ?? visible.value.flatMap(g=>g.songs))

  function select(tab:keyof typeof tabs){
    if(tab===active.value)return
    active.value=tab
    empty.value=false
    detail.value=undefined
    // Reuse an existing combined search, but never submit text on a tab change.
    if((tab==='all' && groups.value.length!==directories.length+1) || tab==='lists' || groups.value[0]?.source==='lists')groups.value=[]
  }
  function search(text:string){
    submitted.value=text.trim()
    detail.value=undefined
    empty.value=!submitted.value
    const sources:Group['source'][]=active.value==='all'?['vps',...directories]:[active.value]
    groups.value=empty.value?[]:sources.map(source=>({source,songs:[],lists:[],page:0,more:false,loading:false,error:''}))
    for(const group of groups.value)void load(group)
  }
  async function load(group:Group,list?:List){
    if(group.loading)return
    group.loading=true
    group.error=''
    try{
      if(group.source==='vps'){
        const songs=await library.songs(submitted.value,group.songs.length)
        group.songs.push(...songs.map(libraryTrack))
        group.more=songs.length===100
        return
      }
      const playlists=group.source==='lists'
      const data=await api<Result>('onlineCatalog',list
        ? {kind:'detail',id:list.id}
        : {source:playlists?'kg':group.source,kind:playlists?'lists':'songs',query:submitted.value,page:group.page+1})
      // Each new query owns fresh groups. Late responses only update their original group.
      if(list){
        if(groups.value.includes(group))detail.value={list,songs:data.songs}
        return
      }
      group.songs.push(...data.songs)
      group.lists.push(...data.lists)
      group.page++
      group.more=data.more
    }catch(error){
      group.error=error instanceof Error && error.message ? error.message : '查询失败，请重试'
    }finally{group.loading=false}
  }
  return {active,visible,detail,results,empty,select,search,load}
}

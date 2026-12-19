// Each document owns its data. Other tabs receive invalidations only.
const reads=new Map<string,{until:number,value:Promise<unknown>}>()
const versions=new Map<string,{until:number,version:string}>()
let scope='',store=''
let enabled=false
let revision=0
let tabs:BroadcastChannel|undefined

export function resetBrowse(allow=enabled){
  reads.clear()
  versions.clear()
  enabled=allow
  revision++
}

// Favorites can also change smart playlists. Keep unrelated album art and lists.
function clearLists(){
  for(const key of reads.keys()){
    if(key.startsWith('getPlaylist') || key.startsWith('getStarred2:'))reads.delete(key)
  }
}

export function invalidateLists(){
  clearLists()
  tabs?.postMessage({scope,lists:true})
}

export function startBrowse(account:string,allow:boolean,settings=account){
  resetBrowse(allow)
  scope=account
  store=settings
  if(!tabs && typeof window!=='undefined' && window.BroadcastChannel){
    tabs=new BroadcastChannel('yitai-browse')
    tabs.onmessage=({data})=>{
      if(data.scope!==scope)return
      if(data.lists)clearLists()
      else resetBrowse(data.store===store ? data.allow : undefined)
    }
  }
}

export function invalidateBrowse(allow?:boolean){
  resetBrowse(allow)
  tabs?.postMessage({scope,store,allow})
}

export function reuse<T>(key:string,load:()=>Promise<T>):Promise<T>{
  if(!enabled)return load()
  const now=Date.now()
  const hit=reads.get(key)
  if(hit && hit.until>now)return hit.value as Promise<T>
  reads.delete(key)
  if(reads.size>=96)reads.delete(reads.keys().next().value!)
  const value=load()
  reads.set(key,{value,until:now+60000})
  value.catch(()=>{if(reads.get(key)?.value===value)reads.delete(key)})
  return value
}

// Keep only validation receipts in memory. The media store controls availability.
export function validation(account:string,key:string){
  const generation=revision
  const current=()=>enabled && account===scope && generation===revision
  return {
    matches(version:string){
      const saved=versions.get(key)
      return current() && saved?.version===version && saved.until>Date.now()
    },
    remember(version:string){
      if(!current())return
      if(versions.size>=512)versions.delete(versions.keys().next().value!)
      versions.set(key,{version,until:Date.now()+300000})
    }
  }
}

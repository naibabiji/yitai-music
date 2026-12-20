// Shared by the page and the audio worker. Keep blobs out of LRU scans.
export const MiB = 1024 ** 2
export const prefetchBytes=MiB/2
export const limits = [500, 1024, 2048, 5120, 10240]
export const defaults = { enabled:true, limit:2048, preload:true, wifi:true }
export type Preferences = typeof defaults
type State = Preferences & { generation:number, limited?:boolean }
type Meta = { scope:string, key:string, version:string, size:number, total:number, used:number }
type Entry = Meta & { blob:Blob }
const stores = ['settings','media','content']
let connection:Promise<IDBDatabase> | undefined
function open(){
  if(!connection) {
    connection=new Promise<IDBDatabase>((resolve,reject)=>{
      const request=indexedDB.open('yitai-media',1)
      request.onupgradeneeded=()=>{
        const db=request.result
        db.createObjectStore('settings')
        db.createObjectStore('media').createIndex('scope','scope')
        db.createObjectStore('content')
      }
      request.onsuccess=()=>{
        const db=request.result
        db.onversionchange=()=>db.close()
        db.onclose=()=>{connection=undefined}
        resolve(db)
      }
      request.onblocked=()=>reject(new Error("缓存数据库正在使用中"))
      request.onerror=()=>reject(request.error)
    }).catch(error=>{connection=undefined;throw error})
  }
  return connection
}
function result<T>(request:IDBRequest<T>){
  return new Promise<T>((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
}
async function transaction<T>(write:boolean, action:(tx:IDBTransaction)=>Promise<T>){
  const tx=(await open()).transaction(stores,write?'readwrite':'readonly')
  const done=new Promise<void>((resolve,reject)=>{
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error ?? Error('aborted'))
  })
  const [value]=await Promise.all([action(tx),done])
  return value
}
async function state(tx:IDBTransaction,scope:string):Promise<State>{
  return await result(tx.objectStore('settings').get(scope)) ?? {...defaults,generation:0}
}
function list(tx:IDBTransaction,scope:string):Promise<Meta[]>{
  return result(tx.objectStore('media').index('scope').getAll(scope))
}
export type MediaKind='songs'|'covers'|'lyrics'
function mediaKind(key:string):MediaKind {
  if(key.startsWith('audio:')) return 'songs'
  if(key.startsWith('/rest/getCoverArt:')) return 'covers'
  return 'lyrics'
}
export function cacheEnabled(scope:string){
  return cachePreferences(scope).then(prefs=>prefs.enabled)
}

export function cachePreferences(scope:string){
  return transaction(false,tx=>state(tx,scope))
}
export async function usage(scope:string){
  return transaction(false,async tx=>{
    const prefs=await state(tx,scope)
    const sizes={songs:0,covers:0,lyrics:0}
    for(const item of await list(tx,scope)) sizes[mediaKind(item.key)]+=item.size
    return {prefs,...sizes,assets:sizes.covers+sizes.lyrics}
  })
}
export function evictions<T extends {size:number,used:number}>(entries:T[],budget:number){
  const expired:T[]=[]
  let bytes=entries.reduce((sum,item)=>sum+item.size,0)
  if(bytes<=budget) return expired
  for(const item of entries.sort((a,b)=>a.used-b.used)){
    if(bytes<=budget) break
    expired.push(item)
    bytes-=item.size
  }
  return expired
}
function trim(tx:IDBTransaction,entries:Meta[],budget:number){
  for(const item of evictions(entries,budget)){
    tx.objectStore('media').delete([item.scope,item.key])
    tx.objectStore('content').delete([item.scope,item.key])
  }
}
export function configure(scope:string,changes:Partial<Preferences>,clear:boolean|MediaKind=false){
  return transaction(true,async tx=>{
    const prefs=await state(tx,scope)
    Object.assign(prefs,changes)
    if(clear || !prefs.enabled) prefs.generation++
    prefs.limited=false
    const items=await list(tx,scope)
    const selected=typeof clear==='string' ? items.filter(item=>mediaKind(item.key)===clear) : items
    trim(tx,selected,clear?0:prefs.limit*MiB)
    tx.objectStore('settings').put(prefs,scope)
  })
}
export async function lookup(scope:string,key:string){
  return transaction(false,async tx=>{
    const prefs=await state(tx,scope)
    if(!prefs.enabled) return
    const meta:Meta|undefined=await result(tx.objectStore('media').get([scope,key]))
    let entry:Entry|undefined
    if(meta){
      const blob=await result(tx.objectStore('content').get([scope,key]))
      if(blob instanceof Blob && blob.size===meta.size) entry={...meta,blob}
    }
    return {scope,key,prefs,entry}
  }).catch(()=>undefined)
}
export type Slot=NonNullable<Awaited<ReturnType<typeof lookup>>>
// A late read failure must not evict a newer replacement.
export async function discard({scope,key,entry}:Slot){
  if(!entry) return
  await transaction(true,async tx=>{
    const media=tx.objectStore('media')
    const meta:Meta|undefined=await result(media.get([scope,key]))
    if(meta?.version===entry.version && meta.size===entry.size){
      media.delete([scope,key])
      tx.objectStore('content').delete([scope,key])
    }
  }).catch(()=>{})
}
export async function touch({scope,key,entry}:Slot){
  if(!entry) return
  await transaction(true,async tx=>{
    const media=tx.objectStore('media')
    const meta:Meta|undefined=await result(media.get([scope,key]))
    if(meta?.version===entry.version) media.put({...meta,used:Date.now()},[scope,key])
  }).catch(()=>{})
}
export async function saveMedia(slot:Slot,version:string,blob:Blob,total=blob.size){
  const {scope,key,prefs}=slot
  if(!version || !blob.size || blob.size>total) return
  try {
    await transaction(true,async tx=>{
      const current=await state(tx,scope)
      const budget=current.limit*MiB
      if(!current.enabled || current.generation!==prefs.generation || blob.size>budget) return
      const entries=await list(tx,scope)
      if(entries.some(e=>e.key===key && e.version===version && e.size>blob.size)) return
      trim(tx,entries.filter(e=>e.key!==key),budget-blob.size)
      const meta:Meta={scope,key,version,size:blob.size,total,used:Date.now()}
      tx.objectStore('media').put(meta,[scope,key])
      tx.objectStore('content').put(blob,[scope,key])
    })
  } catch {
    await transaction(true,async tx=>{
      const current=await state(tx,scope)
      if(current.generation===prefs.generation)
        tx.objectStore('settings').put({...current,limited:true},scope)
    }).catch(()=>{})
  }
}

export const onlineScope=(scope:string)=>'online:'+scope

export async function clearAccountMedia(scope:string){
  const clean=Promise.allSettled([configure(scope,{},true),configure(onlineScope(scope),{},true)])
  await Promise.race([clean,new Promise(resolve=>setTimeout(resolve,1500))])
}

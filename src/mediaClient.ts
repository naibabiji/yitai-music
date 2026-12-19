import { validation } from './browseCache.js'
import { prefetchBytes, saveMedia, touch, lookup } from './mediaStore.js'

export function registerMedia(url:string){
  if('serviceWorker' in navigator) {
    navigator.serviceWorker.register(url,{type:'module',updateViaCache:'none'}).catch(()=>{})
  }
}

type Network = {type?:string,saveData?:boolean}
export function network(){
  return (navigator as Navigator & {connection?:Network}).connection
}

export function knownNetwork(){
  const type=network()?.type
  return !!type && type!=='unknown'
}

export async function warmNext(url:string,signal:AbortSignal){
  const connection=network()
  if(!navigator.serviceWorker?.controller || connection?.saveData) return
  const params=new URL(url,location.origin).searchParams
  const slot=await lookup(params.get('scope')!,'audio:'+params.get('id'))
  if(!slot || slot.entry || !slot.prefs.preload || signal.aborted) return
  if(slot.prefs.wifi && knownNetwork() && connection?.type!=='wifi') return
  const response=await fetch(url+'&warm=1',{headers:{Range:'bytes=0-'+(prefetchBytes-1)},signal})
  if(response.status===206) await response.arrayBuffer()
  else await response.body?.cancel()
}

// After a short reuse window the gateway revalidates the payload, even
// for unchanged IDs. An IndexedDB hit alone never authorizes reuse.
export async function asset(path:string,headers:Record<string,string>,body:URLSearchParams|string,signal:AbortSignal){
  const scope=headers['X-Yitai-Account']
  // The same album appears with and without a revision suffix after a scan.
  // Normalize the lookup only. Send the original ID and validate the bytes.
  const key=path==='/rest/getCoverArt'
    ? String(body).replace(/^(id=al-[a-zA-Z0-9_-]+)_[0-9a-f]{16}(&size=)/,'$1$2')
    : String(body)
  // A revised cover ID must be checked even when its normalized disk key matches.
  const receipt=validation(scope,path+':'+String(body))
  const slot=scope && await lookup(scope,path+':'+key)
  signal.throwIfAborted()
  if(slot && slot.entry && receipt.matches(slot.entry.version)){
    void touch(slot)
    return new Response(slot.entry.blob)
  }
  const requestHeaders={...headers}
  if(typeof body==='string') requestHeaders['Content-Type']='application/json'
  if(slot){
    requestHeaders['X-Yitai-Cache']='1'
    if(slot.entry) requestHeaders['X-Yitai-Version']=slot.entry.version
  }
  const response=await fetch(path,{method:'POST',headers:requestHeaders,body,signal})
  const version=response.headers.get('X-Yitai-Version')
  if(slot && slot.entry && response.status===204 && slot.entry.version===version){
    receipt.remember(version)
    void touch(slot)
    return new Response(slot.entry.blob)
  }
  if(slot && version && response.ok){
    void response.clone().blob().then(blob=>{
      if(path==='/rest/getCoverArt' && !blob.type.startsWith('image/')) return
      receipt.remember(version)
      return saveMedia(slot,version,blob)
    }).catch(()=>{})
  }
  return response
}

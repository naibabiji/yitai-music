import { validation } from './browseCache.js'
import { cachePreferences, prefetchBytes, saveMedia, touch, lookup } from './mediaStore.js'

let registration='尚未注册'
export function mediaProblem(){
  if(!window.isSecureContext) return '请使用受信任的 HTTPS 地址或本机地址。'
  if(!navigator.serviceWorker) return '浏览器不支持 Service Worker 或已限制网站存储。'
  return registration.startsWith('注册失败') ? registration : '页面尚未被接管，请普通刷新后重试。'
}

export async function registerMedia(url:string){
  const sw=navigator.serviceWorker
  if(!sw) return
  registration='注册中'
  // Do not delay online playback indefinitely on slow or blocked registrations.
  await new Promise<void>(resolve=>{
    function finish(){
      clearTimeout(timer)
      sw.removeEventListener('controllerchange',finish)
      resolve()
    }
    const timer=setTimeout(finish,1200)
    sw.addEventListener('controllerchange',finish)
    sw.register(url,{type:'module',updateViaCache:'none'}).then(reg=>{
      registration='已注册'
      if(sw.controller) finish()
      else reg.active?.postMessage('claim-library-page')
    }).catch(error=>{
      registration='注册失败（'+error.name+'）'
      finish()
    })
    if(sw.controller) finish()
  })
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

// Only the player knows which request belongs to its current audio element.
// Keep counters in memory and share only display values with the diagnostic tab.
export function monitorMedia(current:()=>string|undefined){
  if(typeof BroadcastChannel==='undefined') return
  const channel=new BroadcastChannel('yitai-library-diagnostics')
  let play='', network=0, local=false, pending=0, unknown=false, failure=''
  function active(){
    const src=current()
    if(!src) return
    const params=new URL(src).searchParams
    const next=params.get('play')
    if(!next) return
    if(next!==play){
      play=next
      network=pending=0
      local=unknown=false
    }
    return params
  }
  function receive(event:MessageEvent){
    const m=event.data
    if(m?.type!=='library-transfer' || !active() || m.play!==play) return
    if(m.error) failure=m.error
    if(m.local) local=true
    if(m.unknown) unknown=true
    pending+=m.pending??0
    network+=m.bytes??0
  }
  navigator.serviceWorker?.addEventListener('message',receive)
  channel.onmessage=async event=>{
    if(event.data!=='inspect') return
    if(current()===undefined) return
    const params=active()
    const scope=params?.get('scope'),id=params?.get('id')
    const controlled=!!navigator.serviceWorker?.controller
    let database='未检测', cache='暂无曲目'
    try {
      const prefs=await cachePreferences(scope??'')
      database=prefs.limited?'最近写入失败':'可读取'
      if(scope && id){
        const slot=await lookup(scope,'audio:'+id)
        const item=slot?.entry
        cache=!prefs.enabled?'自动缓存已关闭':!slot?'读取失败':!item?'未缓存':
          item.size===item.total?'已完整缓存':'已缓存开头'
      }
    } catch {database='读取失败';cache='无法确认'}
    if(params?.get('play')!==active()?.get('play')) return
    const remote=network>0 || pending>0 || unknown
    const source=local?(remote?'本机和服务器':'本机缓存'):remote?'服务器':params?'暂无记录':'暂无曲目'
    channel.postMessage([
      ['Service Worker',navigator.serviceWorker?registration:'不可用'],
      ['播放器页面',controlled?'已接管':'未接管'],
      ['本机数据库',database],['当前歌曲',cache],['本次播放来源',source],
      ['本次音频传输',unknown?'未计量':pending>0?'读取中'+(network?'（至少 '+network.toLocaleString()+' B）':''):remote||local?network.toLocaleString()+' B':'暂无记录'],
      ['最近异常',!controlled?mediaProblem():database==='最近写入失败'?'缓存写入失败，请检查可用空间':failure||'未发现']
    ])
  }
  return ()=>{
    navigator.serviceWorker?.removeEventListener('message',receive)
    channel.close()
  }
}

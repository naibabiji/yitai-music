/// <reference lib="webworker" />
import { MiB, discard, prefetchBytes, lookup, saveMedia, touch, type Slot } from './mediaStore'

const worker=self as unknown as ServiceWorkerGlobalScope
worker.addEventListener('install',event=>event.waitUntil(worker.skipWaiting()))
worker.addEventListener('activate',event=>event.waitUntil(worker.clients.claim()))
worker.addEventListener('message',event=>{
  if(event.data==='claim-library-page') event.waitUntil(worker.clients.claim())
})
worker.addEventListener('fetch',event=>{
  const request=event.request
  const url=new URL(request.url)
  if(url.origin!==worker.location.origin || url.pathname!=='/rest/stream' ||
      request.method!=='GET' || url.searchParams.get('cache')!=='1') return
  const scope=url.searchParams.get('scope'), id=url.searchParams.get('id')
  if(!scope || !id) return
  event.respondWith(stream(event,scope,id,url.searchParams.has('warm')))
})

// Chrome rejects a seek that switches from a synthetic response to a
// network response with a different URL list, even at the same URL.
function passthrough(response:Response){
  return new Response(response.body,response)
}
async function stream(event:FetchEvent,scope:string,id:string,warm:boolean){
  const request=event.request
  const play=new URL(request.url).searchParams.get('play')
  const client=!warm && event.clientId ? worker.clients.get(event.clientId) : undefined
  function report(values:Record<string,unknown>){
    void client?.then(page=>page?.postMessage({type:'library-transfer',play,...values})).catch(()=>{})
  }
  function bypass(error:string){
    report({unknown:true,error})
    return fetch(request).then(passthrough)
  }
  const slot=await lookup(scope,'audio:'+id)
  if(!slot) return warm?new Response(null,{status:204}):bypass('自动缓存关闭或数据库不可用')
  const cached=slot.entry
  if(warm && (!slot.prefs.preload || cached)) return new Response(null,{status:204})
  const range=request.headers.get('Range')
  const match=range && /^bytes=(\d+)-(\d*)$/.exec(range)
  if(range && !match) return bypass('不支持的分段请求')
  const start=match?Number(match[1]):0
  const end=match?.[2]?Number(match[2])+1:Infinity
  if(start>=end || (cached && start>=cached.total)) return bypass('分段超出缓存范围')
  const headers=new Headers({'X-Yitai-Cache':'1'})
  if(range) headers.set('Range',range)
  let head:ArrayBuffer|undefined
  if(cached && cached.size<cached.total && cached.size<=prefetchBytes && range==='bytes=0-'){
    // Read before requesting a suffix. If the prefix vanished, request all bytes.
    try { head=await cached.blob.arrayBuffer() }
    catch { event.waitUntil(discard(slot)) }
  }
  if(cached && (cached.size===cached.total || head)){
    headers.set('X-Yitai-Version',cached.version)
    headers.set('X-Yitai-Prefix',String(cached.size))
  }
  const response=await fetch(request.url,{headers,signal:request.signal,cache:'no-store'}).catch(error=>{
    report({unknown:true,error:'网络请求中断'})
    throw error
  })
  const version=response.headers.get('X-Yitai-Version')
  if(cached && version===cached.version && response.status===204 && cached.size===cached.total){
    event.waitUntil(touch(slot))
    try {
      const data=cached.blob.slice(start,Math.min(end,cached.total),cached.blob.type)
      const reader=data.stream().getReader()
      const body=new ReadableStream<Uint8Array>({
        async pull(controller){
          try {
            const chunk=await reader.read()
            if(chunk.done) controller.close()
            else controller.enqueue(chunk.value)
          } catch(error){
            report({error:'本机音频读取失败'})
            await discard(slot)
            controller.error(error)
          }
        },
        cancel(reason){return reader.cancel(reason)}
      })
      report({local:true})
      return audioResponse(body,data.type,start,data.size,cached.total,!!range)
    } catch {
      event.waitUntil(discard(slot))
      return bypass('本机音频读取失败')
    }
  }
  function skip(error:string){
    report({unknown:true,error})
    return passthrough(response)
  }
  if(!version || !response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith('audio/')) return skip(!response.ok?'服务器响应 '+response.status:!version?'缺少音频版本标记':'音频类型或正文异常')
  const parts=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')
  const offset=parts?Number(parts[1]):0
  const total=Number(parts?.[3] ?? response.headers.get('Content-Length'))
  const length=parts?Number(parts[2])+1-offset:total
  const prefix=offset && cached && cached.version===version && cached.size===offset &&
    cached.total===total && head?.byteLength===offset ? head : undefined
  if((offset && !prefix) || !total || (response.status===206 && !parts)) return skip('非连续分段或长度未知')
  const type=response.headers.get('Content-Type')!
  const size=length+offset
  if((size<total && size>prefetchBytes) || (size>slot.prefs.limit*MiB && !prefix)) return skip('分段或歌曲超过缓存限制')
  report({pending:1,local:!!prefix})
  const body=record(event,slot,response.body,version,type,size,total,(bytes,finished,error)=>{
    report({pending:finished?-1:0,bytes,error})
  },prefix)
  return audioResponse(body,type,0,size,total,response.status===206)
}

function audioResponse(body:ReadableStream<Uint8Array>,type:string,start:number,length:number,total:number,partial:boolean){
  const headers=new Headers({'Content-Type':type,'Content-Length':String(length),'Accept-Ranges':'bytes','Cache-Control':'no-store'})
  if(partial) headers.set('Content-Range','bytes '+start+'-'+(start+length-1)+'/'+total)
  return new Response(body,{headers,status:partial?206:200})
}

// Feed the player as bytes arrive. A cancelled or truncated response never
// becomes a full track. Flush small chunks into blobs to bound JS heap use.
function record(event:FetchEvent,slot:Slot,source:ReadableStream<Uint8Array>,version:string,type:string,size:number,total:number,progress:(bytes:number,finished:boolean,error?:string)=>void,prefix?:ArrayBuffer){
  const reader=source.getReader()
  const keep=size<=slot.prefs.limit*MiB
  const blobs:BlobPart[]=prefix?[prefix]:[]
  let bytes=prefix?.byteLength ?? 0
  let ended=false, reported=bytes
  function complete(error?:string){
    if(ended) return
    ended=true
    progress(bytes-reported,true,error)
    done(!error && keep?saveMedia(slot,version,new Blob(blobs,{type}),total):undefined)
  }
  let pending:BlobPart[]=[], buffered=0
  function flush(){
    if(buffered) blobs.push(new Blob(pending))
    pending=[]
    buffered=0
  }
  let done!:(value?:void|PromiseLike<void>)=>void
  event.waitUntil(new Promise<void>(resolve=>{done=resolve}))
  // Audio elements can stop pulling well before EOF. Allow one extra
  // byte of demand so even a full queue gets the final done notification.
  return new ReadableStream<Uint8Array>({
    start(controller){
      if(prefix) controller.enqueue(new Uint8Array(prefix))
    },
    async pull(controller){
      try {
        const chunk=await reader.read()
        if(chunk.done){
          controller.close()
          flush()
          complete(bytes===size?undefined:'音频未读完整')
          return
        }
        const data=chunk.value
        bytes+=data.byteLength
        if(bytes-reported>=MiB){
          progress(bytes-reported,false)
          reported=bytes
        }
        if(!keep){ controller.enqueue(data); return }
        buffered+=data.byteLength
        pending.push(data as BlobPart)
        if(buffered>=1024*1024) flush()
        controller.enqueue(data)
      } catch(error){complete('音频流读取失败');controller.error(error)}
    },
    cancel(reason){complete('切歌或浏览器取消读取');return reader.cancel(reason)}
  },keep && size===total && total<=8*MiB
    ? {highWaterMark:total+1,size:chunk=>chunk.byteLength}
    : undefined)
}

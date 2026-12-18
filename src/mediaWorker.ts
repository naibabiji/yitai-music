/// <reference lib="webworker" />
import { MiB, discard, prefetchBytes, lookup, saveMedia, touch, type Slot } from './mediaStore'

const worker=self as unknown as ServiceWorkerGlobalScope
worker.addEventListener('install',event=>event.waitUntil(worker.skipWaiting()))
worker.addEventListener('activate',event=>event.waitUntil(worker.clients.claim()))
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
  const slot=await lookup(scope,'audio:'+id)
  if(!slot) return warm?new Response(null,{status:204}):fetch(request).then(passthrough)
  const cached=slot.entry
  if(warm && (!slot.prefs.preload || cached)) return new Response(null,{status:204})
  const range=request.headers.get('Range')
  const match=range && /^bytes=(\d+)-(\d*)$/.exec(range)
  if(range && !match) return fetch(request).then(passthrough)
  const start=match?Number(match[1]):0
  const end=match?.[2]?Number(match[2])+1:Infinity
  if(start>=end || (cached && start>=cached.total)) return fetch(request).then(passthrough)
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
  const response=await fetch(request.url,{headers,signal:request.signal,cache:'no-store'})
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
            await discard(slot)
            controller.error(error)
          }
        },
        cancel(reason){return reader.cancel(reason)}
      })
      return audioResponse(body,data.type,start,data.size,cached.total,!!range)
    } catch {
      event.waitUntil(discard(slot))
      return fetch(request).then(passthrough)
    }
  }
  if(!version || !response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith('audio/')) return passthrough(response)
  const parts=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')
  const offset=parts?Number(parts[1]):0
  const total=Number(parts?.[3] ?? response.headers.get('Content-Length'))
  const length=parts?Number(parts[2])+1-offset:total
  const prefix=offset && cached && cached.version===version && cached.size===offset &&
    cached.total===total && head?.byteLength===offset ? head : undefined
  if((offset && !prefix) || !total || (response.status===206 && !parts)) return passthrough(response)
  const type=response.headers.get('Content-Type')!
  const size=length+offset
  if((size<total && size>prefetchBytes) || (size>slot.prefs.limit*MiB && !prefix)) return passthrough(response)
  const body=record(event,slot,response.body,version,type,size,total,prefix)
  return audioResponse(body,type,0,size,total,response.status===206)
}

function audioResponse(body:ReadableStream<Uint8Array>,type:string,start:number,length:number,total:number,partial:boolean){
  const headers=new Headers({'Content-Type':type,'Content-Length':String(length),'Accept-Ranges':'bytes','Cache-Control':'no-store'})
  if(partial) headers.set('Content-Range','bytes '+start+'-'+(start+length-1)+'/'+total)
  return new Response(body,{headers,status:partial?206:200})
}

// Feed the player as bytes arrive. A cancelled or truncated response never
// becomes a full track. Flush small chunks into blobs to bound JS heap use.
function record(event:FetchEvent,slot:Slot,source:ReadableStream<Uint8Array>,version:string,type:string,size:number,total:number,prefix?:ArrayBuffer){
  const reader=source.getReader()
  const keep=size<=slot.prefs.limit*MiB
  const blobs:BlobPart[]=prefix?[prefix]:[]
  let bytes=prefix?.byteLength ?? 0
  let pending:BlobPart[]=[], buffered=0
  function flush(){
    if(buffered) blobs.push(new Blob(pending))
    pending=[]
    buffered=0
  }
  let done!:(value?:void|PromiseLike<void>)=>void
  event.waitUntil(new Promise<void>(resolve=>{done=resolve}))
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
          done(keep && bytes===size?saveMedia(slot,version,new Blob(blobs,{type}),total):undefined)
          return
        }
        const data=chunk.value
        if(!keep){ controller.enqueue(data); return }
        bytes+=data.byteLength
        buffered+=data.byteLength
        pending.push(data as BlobPart)
        if(buffered>=1024*1024) flush()
        controller.enqueue(data)
      } catch(error){done();controller.error(error)}
    },
    cancel(reason){done();return reader.cancel(reason)}
  })
}

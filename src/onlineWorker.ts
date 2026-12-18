/// <reference lib="webworker" />
export {}
const worker=self as unknown as ServiceWorkerGlobalScope
worker.addEventListener('install',event=>event.waitUntil(worker.skipWaiting()))
worker.addEventListener('activate',event=>event.waitUntil(worker.clients.claim()))
worker.addEventListener('message',event=>{
  if(event.data==='claim-online-page')event.waitUntil(worker.clients.claim())
  // Keep already-open pages working. A byte change is required for browsers
  // to install the new worker response policy on existing registrations.
  if(event.data==='anonymous-audio' || event.data==='anonymous-audio-https')event.ports[0]?.postMessage(true)
})
worker.addEventListener('fetch',event=>{
  const request=event.request
  const url=new URL(request.url)
  // Return the opaque media response directly so the browser can decode it.
  // Never give external audio the player's credentials or private media cache.
  if(url.origin!==worker.location.origin && request.destination==='audio' && request.mode==='no-cors'){
    event.respondWith(fetch(request,{credentials:'omit',referrerPolicy:'no-referrer'}))
  }
})

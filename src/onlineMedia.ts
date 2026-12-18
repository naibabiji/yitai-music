const workerPath='/online/audio-worker.js'
let registration:Promise<ServiceWorkerRegistration|undefined> | undefined

export function registerOnlineMedia(){
  registration=navigator.serviceWorker?.register(workerPath,{type:'module',updateViaCache:'none'}).then(reg=>{
    // Hard reload can leave this page uncontrolled even with an active worker.
    if(reg.active && !navigator.serviceWorker.controller)reg.active.postMessage('claim-online-page')
    return reg
  }).catch(()=>undefined)
}

// Only accept a handshake from the worker actually controlling this page.
export function anonymousAudioWorker():Promise<boolean>{
  const workers=navigator.serviceWorker
  if(!workers || !registration)return Promise.resolve(false)
  return new Promise(resolve=>{
    let port:MessagePort|undefined
    const timer=setTimeout(()=>finish(false),1200)
    function finish(ok:boolean){
      clearTimeout(timer)
      workers.removeEventListener('controllerchange',check)
      port?.close()
      resolve(ok)
    }
    function check(){
      port?.close()
      const controller=workers.controller
      if(!controller || new URL(controller.scriptURL).pathname!==workerPath)return
      const {port1,port2}=new MessageChannel()
      port=port1
      port1.onmessage=e=>{
        if(controller===workers.controller)finish(e.data===true)
      }
      try {controller.postMessage('anonymous-audio-https',[port2])} catch {finish(false)}
    }
    workers.addEventListener('controllerchange',check)
    check()
    registration?.then(reg=>{if(!reg && !port)finish(false)})
  })
}

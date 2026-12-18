import { LXBudget, LXLimitError } from './lxLimits'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import { sourceRequest, InsecureRequestError, ResolutionError, type LXRequest } from './lxRequest'
import guest from './lxGuest.js?raw'
import md5 from 'js-md5/build/md5.min.js?raw'

// Only the reviewed XingHai 3.2.23 script uses these two startup calls
// purely for diagnostics. Older versions derive their token from the IP.
async function optionalStartupChecks(script:string){
  if(!script.includes('XingHaiMusicSource') || !script.includes('v3.2.23') || !self.crypto?.subtle)return false
  const bytes=new TextEncoder().encode(script.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n'))
  const digest=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('')===
    '32354bd9c539e15c96cf3c3bbeff862ea446b17097eb40730ed0a14b3f400cee'
}

self.onmessage = ({data}) => {
  evaluate(data).catch(() => self.postMessage({error:'engine'}))
}

async function evaluate(data: {script:string, track?:import('./lx').Track, sourceId?:string, resolveScope?:string, discover?:boolean, action?:string}) {
  const skipChecks=await optionalStartupChecks(data.script)
  const engine = await newQuickJSWASMModuleFromVariant(variant)
  const vm = engine.newContext()
  // Waiting on the network does not consume the guest execution budget.
  let deadline = Date.now() + 2500
  vm.runtime.setMemoryLimit(32 * 1024 * 1024)
  vm.runtime.setInterruptHandler(() => Date.now() >= deadline)
  function run(code:string, read=false) {
    const result = vm.evalCode(code, 'source.js', {type:'global'})
    if (result.error) {
      result.error.dispose()
      throw Error()
    }
    try {
      return read && vm.typeof(result.value)==='string' ? vm.getString(result.value) : ''
    } finally {
      result.value.dispose()
    }
  }
  type Reply = {id:number, error?:string, response?:Awaited<ReturnType<typeof sourceRequest>>}
  const budget = new LXBudget()
  const pending = new Map<number, {controller:AbortController, reply:Promise<Reply>}>()
  let networkError = ''
  let lookupStatus = 0, lookupCode = 0
  let resolver:string|undefined
  function sendRequests(resolving:boolean) {
    const raw = run('takeLXRequests()',true)
    if (raw.length > 512 * 1024) throw new LXLimitError()
    const requests: (LXRequest & {cancel?:boolean})[] = JSON.parse(raw)
    if (!Array.isArray(requests) || requests.length > 64) throw new LXLimitError()
    for (const {id,cancel} of requests) {
      if (!cancel) continue
      pending.get(id)?.controller.abort()
      pending.delete(id)
    }
    const cancelled = new Set(requests.filter(r => r.cancel).map(r => r.id))
    for (const request of requests) {
      const {id} = request
      if (cancelled.has(id) || pending.has(id) || !Number.isSafeInteger(id)) continue
      if (skipChecks && !resolving) {
        const path=new URL(request.address).pathname
        if(path==='/ip.php' || path==='/lx/versionh2.php')continue
      }
      if (resolving && data.discover) {
        if (request.options.method?.toUpperCase() === 'GET' || !request.options.method) {
          const target=new URL(request.address)
          if (target.protocol==='http:' && !target.username && !target.password) resolver ??= target.href
        }
        continue
      }
      budget.start(pending.size)
      const controller = new AbortController()
      const reply = sourceRequest(request, controller.signal, budget, data.resolveScope, data.sourceId, resolving && data.action!=='lyric').then(
        response => ({id,response}),
        error => ({id,error:error instanceof LXLimitError ? 'limit' : error instanceof ResolutionError
          ? (error.status===401 ? 'session' : error.status===403 ? 'denied' : 'relay')
          : error instanceof InsecureRequestError ? 'insecure'
          : error?.name === 'TimeoutError' ? 'timeout' : 'network'})
      )
      pending.set(id,{controller,reply})
    }
  }
  async function drain(resolving=false) {
    while (Date.now() < deadline) {
      const jobs = vm.runtime.executePendingJobs()
      if (jobs.error) {
        jobs.error.dispose()
        throw Error()
      }
      const delay = run(resolving ? 'nextLXTimer(true)' : 'nextLXTimer(false)', true)
      sendRequests(resolving)
      if (resolving && data.discover && resolver) return
      if (!delay && !pending.size) return
      if (delay === '0') continue

      const waiting: Promise<Reply | undefined>[] = Array.from(pending.values(), item => item.reply)
      let timer: ReturnType<typeof setTimeout> | undefined
      if (delay) waiting.push(new Promise(resolve => {
        timer = setTimeout(() => resolve(undefined), Number(delay))
      }))
      const start = Date.now()
      const reply = await Promise.race(waiting)
      clearTimeout(timer)
      deadline += Date.now() - start
      if (!reply) continue
      pending.delete(reply.id)
      if (reply.error === 'limit') throw new LXLimitError()
      if (reply.error) networkError = reply.error
      // Keep the original response available to scripts that handle failures
      // themselves. Only report the status if no playable URL is produced.
      if (resolving && reply.response) {
        lookupStatus = reply.response.statusCode
        const body = reply.response.body
        const code = body && typeof body === 'object' && 'code' in body ? body.code : undefined
        lookupCode = typeof code === 'number' || typeof code === 'string' ? Number(code) : 0
      }
      // Responses cross the boundary as data, never as executable source.
      const payload = vm.newString(JSON.stringify(reply))
      vm.setProp(vm.global,'lxResponse',payload)
      payload.dispose()
      run('acceptLXResponse(lxResponse)')
    }
    throw Error()
  }
  try {
    const raw = vm.newString(data.script)
    vm.setProp(vm.global, 'lxRawScript', raw)
    raw.dispose()
    run(guest)
    // Run the checksum library inside QuickJS without exposing host objects.
    run(`((module) => {
${md5}
lx.utils.crypto = {md5: module.exports.md5}
})({exports: {}})`)
    run(data.script)
    await drain()
    if (data.track) {
      // Optional startup probes must not mask the actual lookup result.
      networkError = ''
      const {source, quality, musicInfo} = data.track
      run('resolveLX(...' + JSON.stringify([source, quality, musicInfo, data.action ?? 'musicUrl']) + ')')
      await drain(true)
    }
    const result = run('inspectLX()', true)
    // Some sources return lyrics only from their in-memory musicUrl cache.
    // Run pending JS promises only. Do not dispatch any new network requests.
    let cachedLyric:string|undefined
    if(data.track && data.action==='musicUrl' && !data.discover){
      try{
        const info=JSON.parse(result)
        const {source,quality,musicInfo}=data.track
        if(info.url && info.lyricSources?.includes(source)){
          run('resolveLX(...'+JSON.stringify([source,quality,musicInfo,'lyric'])+')')
          const jobs=vm.runtime.executePendingJobs()
          if(jobs.error)jobs.error.dispose()
          else{
            const answer=JSON.parse(run('inspectLX()',true)).url
            const text=typeof answer==='string'?answer:answer?.lyric
            if(typeof text==='string' && text.trim())cachedLyric=text
          }
        }
      }catch{ /* Optional metadata must not invalidate a resolved track. */ }
    }
    self.postMessage({result,networkError,resolver,lookupCode,lookupStatus,cachedLyric})
  } catch (error) {
    self.postMessage({error: error instanceof LXLimitError ? "limit" : Date.now() >= deadline ? 'timeout' : networkError || 'script',lookupCode,lookupStatus})
  } finally {
    for (const item of pending.values()) item.controller.abort()
    vm.dispose()
  }
}

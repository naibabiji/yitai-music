import { limitedText, LXLimitError, scriptLimit } from './lxLimits'
import LXWorker from './lxWorker?worker'
import { headers, checkSession } from './api'
import { platforms as names, qualities, type Capabilities, type Platform } from './lxCatalog'

export type Source = { id:string, name?:string, url?:string, shared?:boolean }
export type Track = { source:string, quality:string, musicInfo:Record<string,unknown> }
type Report = { lyricSources:Platform[], capabilities:Capabilities, platforms:string[], network:boolean, warning?:string, url?:string, resolver?:string, lyric?:string }


const networkFailure = '音源请求失败，浏览器无法连接接口或读取跨域响应。'
function report(raw:string, warning:string, track?:Track, upstream=''):Report {
  const {sources, network, url, lyricSources=[]} = JSON.parse(raw)
  const platforms = []
  const capabilities:Capabilities = {}
  for (const [id, label] of Object.entries(names)) {
    const values = sources?.[id]
    if (!Array.isArray(values)) continue
    const quality = qualities.filter(q => values.includes(q))
    if (!quality.length) continue
    capabilities[id as Platform] = quality
    platforms.push(label + ' ' + quality.join(' / '))
  }
  if (!platforms.length) throw Error(warning || '未识别到支持获取播放地址的 LX 在线音源')
  if (track) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || !URL.canParse(url)) throw Error(warning || upstream || '未能解析播放地址')
    return {lyricSources, capabilities, platforms, network:!!network, warning, url}
  }
  return {lyricSources, capabilities, platforms, network:!!network, warning}
}

export function runLX(script:string, track?:Track, signal?:AbortSignal, resolveScope?:string, discover=false, action:'musicUrl'|'lyric'='musicUrl', sourceId?:string):Promise<Report> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const worker = new LXWorker()
    const timeout = track ? '获取播放地址超时，请稍后重试' : '脚本检查超时'
    const failed = '脚本初始化失败，可能需要其他 LX 接口'
    const timer = setTimeout(() => stop(timeout), 8000)
    const abort = () => stop('已取消检查')
    function stop(message?:string) {
      clearTimeout(timer)
      signal?.removeEventListener('abort',abort)
      worker.terminate()
      if (message) reject(Error(message))
    }
    signal?.addEventListener('abort',abort)
    const engineFailure = '无法启动音源检查，请检查浏览器是否支持 WebAssembly'
    worker.onerror = () => stop(engineFailure)
    worker.onmessage = ({data}) => {
      stop()
      if (data.error === 'engine') return reject(Error(engineFailure))
      const problem = data.networkError || data.error
      if (problem==='limit') return reject(new LXLimitError())
      if (problem==='session') {checkSession(401);return reject(Error('请重新登录'))}
      const upstream = Number.isInteger(data.lookupStatus) && data.lookupStatus>=400 && data.lookupStatus<=599
        ? `取址接口返回 HTTP ${data.lookupStatus}，未获取到播放地址。请稍后重试或更换音源。`
        : Number.isInteger(data.lookupCode) && data.lookupCode>=400 && data.lookupCode<=599
          ? `音源返回业务码 ${data.lookupCode}，未获取到播放地址。请检查音源是否可用或切换平台。` : ''
      const warning = problem==='denied' ? '服务器未允许此音源取址，请联系站长。'
        : problem==='relay' ? '服务器无法代为获取播放地址，请稍后重试。'
        : problem==='insecure' ? '音源请求了 HTTP 接口，HTTPS 页面可能会拦截。请换用支持 HTTPS 的音源。'
        : problem==='network' ? networkFailure + (track && action==='musicUrl' ? '未取得播放地址，请切换音源。重新上传同一脚本无法解决接口跨域问题。' : '')
        : problem==='timeout' ? timeout : ''
      if (data.error) return reject(Error(warning || upstream || failed))
      if(action==='lyric'){
        try{
          const result=JSON.parse(data.result).url
          const text=typeof result==='string'?result:result?.lyric
          resolve({...report(data.result,warning),lyric:typeof text==='string'?text:undefined})
        }catch{reject(Error('歌词格式无效'))}
        return
      }
      try { resolve({...report(data.result, warning, discover ? undefined : track, upstream),resolver:data.resolver,lyric:data.cachedLyric}) }
      catch (error) { reject(error instanceof SyntaxError ? Error(failed) : error) }
    }
    worker.postMessage({script,track,sourceId,resolveScope,discover,action})
  })
}

export async function readScript(source:Source, signal:AbortSignal) {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(20000)])
  let script:string
  if (source.url) {
    try {
      const res = await fetch(source.url, {credentials:'omit',referrerPolicy:'no-referrer',signal:requestSignal})
      if (!res.ok) throw Error()
      script = await limitedText(res)
    } catch (error) {
      if (error instanceof LXLimitError) throw error
      throw Error('浏览器无法读取该链接，可能受跨域限制。可改用脚本文件。')
    }
  } else {
    const res = await fetch('/api/sourceScript', {method:'POST', headers:{...headers,'Content-Type':'application/json'},
      body:JSON.stringify({id:source.id,shared:source.shared}), signal:requestSignal})
    checkSession(res.status)
    if (!res.ok) throw Error('无法读取已保存的脚本，请重新打开音源列表')
    script = await limitedText(res)
  }
  return script
}

// Ask the isolated script to build a request for a fictitious KG track.
// The worker intercepts it before any lookup is sent.
export async function discoverResolver(input:File|string, signal:AbortSignal) {
  if (typeof input !== 'string' && input.size > scriptLimit) throw new LXLimitError()
  const script = typeof input==='string' ? await readScript({id:'',url:input},signal) : await input.text()
  const hash='0123456789abcdef0123456789abcdef'
  const type='128k'
  const musicInfo={source:'kg',name:'测试',singer:'测试',songmid:'1',hash,types:[{type,hash}],_types:{[type]:{type,hash}}}
  const result=await runLX(script,{source:'kg',quality:type,musicInfo},signal,undefined,true)
  return result.resolver
}

export async function checkSource(source:Source, signal:AbortSignal) {
  const scope = source.shared && !source.url ? headers['X-Yitai-Account'] : undefined
  return runLX(await readScript(source,signal), undefined, signal, scope, false,'musicUrl',source.id)
}

export type OnlineSong = import('./api').Song & {online:{sourceId:string,autoQuality?:boolean,shared?:boolean,track:Track,hasLyrics?:boolean}}

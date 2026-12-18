import { limitedText, type LXBudget } from './lxLimits'
// This file runs only in the worker. Build a new request from LX data;
// never merge in player headers or pass guest objects straight to fetch.
export interface LXRequest {
  id: number
  address: string
  options: {
    method?: string
    headers?: Record<string,string>
    timeout?: number
    body?: unknown
    form?: Record<string,string>
    formData?: Record<string,string>
  }
}

export class InsecureRequestError extends Error {}
export class ResolutionError extends Error {
  constructor(readonly status:number) { super() }
}

export async function sourceRequest({address,options}: LXRequest, cancel: AbortSignal, budget:LXBudget, resolveScope?:string, sourceId?:string, resolving=true) {
  const url = new URL(address)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.hostname.replace(/\.$/,'') === self.location.hostname.replace(/\.$/,'')) {
    throw Error('invalid source destination')
  }
  const headers = new Headers(options.headers)
  const timeout = Number(options.timeout)
  const signal = timeout > 0 ? AbortSignal.any([cancel,AbortSignal.timeout(timeout)]) : cancel
  const sharedAPI=sourceId && url.protocol==='https:' && (url.pathname==='/lx/api/token.php' ||
    (resolving && url.pathname==='/lx/api/' && ['kw','kg','wy'].includes(url.searchParams.get('source') ?? '')))
  if (resolveScope && (sharedAPI || (resolving && url.protocol==='http:')) && (options.method || 'GET').toUpperCase()==='GET'
      && options.body==null && !options.form && !options.formData) {
    const fields:Record<string,string> = {}
    const allowed = sharedAPI ? ['accept','user-agent','x-client','x-token']
      : ['accept','user-agent','ver','source-ver','tag','x-request-key']
    for (const name of allowed) {
      if (headers.has(name)) fields[name]=headers.get(name)!
    }
    const response = await fetch('/api/resolveMusic', {
      method:'POST', signal, redirect:'error', referrerPolicy:'no-referrer',
      headers:{'Content-Type':'application/json','X-Yitai':'1','X-Yitai-Account':resolveScope},
      body:JSON.stringify({address:url.href,headers:fields,sourceId:sharedAPI ? sourceId : undefined})
    })
    if (!response.ok) throw new ResolutionError(response.status)
    return JSON.parse(await limitedText(response,budget)) as {statusCode:number,statusMessage:string,headers:Record<string,string>,body:unknown}
  }
  for (const key of Array.from(headers.keys())) {
    if (/^(cookie2?|user-agent|referer|origin|x-yitai(?:-.*)?|x-nd-authorization)$/i.test(key)) headers.delete(key)
  }
  let body: BodyInit | undefined
  if (options.form) {
    body = new URLSearchParams(options.form)
  } else if (options.formData) {
    body = new FormData()
    for (const [key, value] of Object.entries(options.formData)) body.append(key, value)
    headers.delete('content-type')
  } else if (typeof options.body === 'string') {
    body = options.body
  } else if (options.body != null) {
    body = JSON.stringify(options.body)
    if (!headers.has('content-type')) headers.set('content-type','application/json')
  }
  const response = await fetch(url, {
    method:options.method || (body ? 'POST' : 'GET'), headers, body, signal,
    mode:'cors', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer'
  }).catch(error => {
    if (error instanceof TypeError && self.location.protocol === 'https:' && url.protocol === 'http:') {
      throw new InsecureRequestError()
    }
    throw error
  })
  const text = await limitedText(response,budget)
  let content: unknown = text
  try { content = JSON.parse(text) } catch { /* Plain-text responses are valid. */ }
  return {
    statusCode:response.status, statusMessage:response.statusText,
    headers:Object.fromEntries(response.headers), body:content
  }
}

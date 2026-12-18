// Loaded as text only inside QuickJS. No host functions are exported to guests.
(() => {
  let init, listener, url, network = false
  const events = {request:'request', inited:'inited', updateAlert:'updateAlert'}
  globalThis.console = {log(){}, warn(){}, error(){}, info(){}, debug(){}, group(){}, groupEnd(){}}
  // Keep timer callbacks inside this context. The worker only sees a delay.
  const timers = new Map()
  let nextTimer = 0
  globalThis.setTimeout = (fn, ms, ...args) => {
    const id = ++nextTimer
    timers.set(id, {at: Date.now() + Math.max(0, Number(ms) || 0), fn, args})
    return id
  }
  globalThis.clearTimeout = id => timers.delete(id)
  globalThis.nextLXTimer = resolving => {
    if (resolving ? url !== undefined : init !== undefined) return ''
    let first
    for (const [id, timer] of timers) {
      if (!first || timer.at < first.at) first = {id, ...timer}
    }
    if (!first) return ''
    const delay = first.at - Date.now()
    if (delay > 0) return String(delay)
    timers.delete(first.id)
    first.fn(...first.args)
    return '0'
  }
  let nextRequest = 0
  const callbacks = new Map()
  const outgoing = []
  globalThis.takeLXRequests = () => JSON.stringify(outgoing.splice(0))
  globalThis.acceptLXResponse = raw => {
    const {id, error, response} = JSON.parse(raw)
    const callback = callbacks.get(id)
    callbacks.delete(id)
    if (callback) callback(error ? new Error(error) : null, response, response?.body)
  }
  function scriptInfo(rawScript) {
    const info = {name:'', description:'', version:'', author:'', homepage:'', rawScript}
    const header = /^\s*\/\*([\s\S]*?)\*\//.exec(rawScript)?.[1] || ''
    for (const line of header.split(/\r?\n/)) {
      const field = /^\s*\*?\s*@(name|description|version|author|homepage)\s+(.+)$/.exec(line)
      if (field) info[field[1]] = field[2].trim()
    }
    return info
  }
  globalThis.lx = {
    currentScriptInfo: scriptInfo(globalThis.lxRawScript),
    utils: {
      buffer: {
        from(value, encoding = 'utf8') {
          if (typeof value !== 'string') return new Uint8Array(value)
          if (encoding === 'hex') {
            if (!/^(?:[\da-f]{2})*$/i.test(value)) throw Error('Invalid hex')
            return Uint8Array.from(value.match(/../g) || [], pair => parseInt(pair, 16))
          }
          if (!/^utf-?8$/i.test(encoding)) throw Error('Unsupported encoding')
          const bytes = encodeURIComponent(value).replace(/%([\da-f]{2})/gi,
            (_, pair) => String.fromCharCode(parseInt(pair, 16)))
          return Uint8Array.from(bytes, c => c.charCodeAt(0))
        },
        bufToString(bytes, encoding = 'utf8') {
          const hex = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0'))
          if (encoding === 'hex') return hex.join('')
          if (!/^utf-?8$/i.test(encoding)) throw Error('Unsupported encoding')
          return decodeURIComponent(hex.length ? '%' + hex.join('%') : '')
        },
      },
    },
    EVENT_NAMES: events,
    env: 'desktop',
    version: '2.0.0',
    on(event, callback) {
      if (event === events.request) listener = callback
    },
    send(event, data) {
      if (event === events.inited) init = data
      return Promise.resolve()
    },
    request(address, options, callback) {
      network = true
      const id = ++nextRequest
      callbacks.set(id, callback)
      outgoing.push({id, address, options:options || {}})
      return () => {
        if (callbacks.delete(id)) outgoing.push({id, cancel:true})
      }
    },
  }
  delete globalThis.lxRawScript
  globalThis.inspectLX = () => {
    const sources = {}, lyricSources = []
    if (init?.sources && init.status !== false && typeof listener === 'function') {
      for (const id of ['kw','kg','tx','wy','mg']) {
        const item = init.sources?.[id]
        if (!item?.actions?.includes('musicUrl') || !Array.isArray(item.qualitys)) continue
        if(item.actions.includes('lyric'))lyricSources.push(id)
        sources[id] = ['128k','320k','flac','flac24bit'].filter(q => item.qualitys.includes(q))
      }
    }
    return JSON.stringify({sources,network,url,lyricSources})
  }
  globalThis.resolveLX = async (source, type, musicInfo, action) => {
    if (action==='lyric' && !init?.sources?.[source]?.actions?.includes('lyric')) {
      url = null
      return
    }
    url = undefined
    url = await listener({source, action, info:{type,musicInfo}})
  }
})()

export interface Verse {
  start?: number
  value: string
}

export interface Lyrics {
  synced: boolean
  offset?: number
  line?: Verse[]
}

// Navidrome supplies timestamps in milliseconds. Keep untimed text readable.
export function prepareLyrics(versions: Lyrics[]) {
  const available = versions.filter(version => version.line?.some(row => row.value?.trim()))
  const version = available.find(item => item.synced) ?? available[0]
  if (!version?.line) return []
  const lines = version.line.filter(row => row.value?.trim())
  if (!version.synced || !lines.every(row => Number.isFinite(row.start))) {
    return lines.map(row => ({ value: row.value, start: undefined }))
  }
  const grouped = new Map<number, string>()
  for (const row of lines) {
    const time = Math.max(0, row.start! - (version.offset ?? 0))
    const previous = grouped.get(time)
    grouped.set(time, previous ? previous + '\n' + row.value : row.value)
  }
  return Array.from(grouped, ([start,value]) => ({ start, value })).sort((a,b) => a.start - b.start)
}

export function activeLine(lines: Verse[], seconds: number) {
  let low = 0, high = lines.length
  while (low < high) {
    const mid = (low + high) >>> 1
    const time = lines[mid].start
    if (time !== undefined && time <= seconds * 1000) low = mid + 1
    else high = mid
  }
  return low - 1
}

export interface Match {
  trackName:string
  artistName:string
  albumName:string
  duration:number
  syncedLyrics?:string
  plainLyrics?:string
}

export function rankMatches(data:Match[],duration:number){
  return data.filter(item=>item && typeof item.trackName==='string' && typeof item.artistName==='string'
    && Number.isFinite(item.duration) && [item.syncedLyrics,item.plainLyrics].every(text=>text==null||typeof text==='string')
    && (item.syncedLyrics?.trim()||item.plainLyrics?.trim()))
    .sort((a,b)=>Math.abs(a.duration-duration)-Math.abs(b.duration-duration)
      || Number(!!b.syncedLyrics)-Number(!!a.syncedLyrics))
}

export function previewLyrics(text:string):Verse[]{
  const rows:Verse[]=[]
  for(const line of text.split(/\r?\n/)){
    const stamps=[...line.matchAll(/\[(\d+):(\d\d(?:\.\d+)?)\]/g)]
    const value=line.replace(/\[\d+:\d\d(?:\.\d+)?\]/g,'').trim()
    if(value)for(const m of stamps)rows.push({start:Math.round((Number(m[1])*60+Number(m[2]))*1000),value})
  }
  return rows.length?prepareLyrics([{synced:true,line:rows}]):text.split(/\r?\n/).filter(Boolean).map(value=>({value}))
}

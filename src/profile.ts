import type { Song } from './api.js'

export function read<T>(key:string):Partial<T> {
  try {return JSON.parse(localStorage.getItem(key) || '{}') ?? {}}
  catch {return {}}
}
export function store(key:string,value:unknown) {
  try {localStorage.setItem(key,JSON.stringify(value));return true}
  catch {return false}
}

export async function resolveQueue(ids:string[],index:number,known:Song[],get:(id:string)=>Promise<Song>){
  const cache = new Map(known.map(song=>[song.id,song]))
  const missing = [...new Set(ids.filter(id=>!cache.has(id)))]
  async function resolve(){
    while (missing.length) {
      const id = missing.shift()!
      try {
        const song = await get(id)
        if (song?.id===id) cache.set(id,song)
      } catch (error) {
        if (!(error instanceof Error && error.message==='70')) throw error
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(4,missing.length)},resolve))
  const songs:Song[] = []
  let position = -1
  ids.forEach((id,i)=>{
    const song = cache.get(id)
    if (song) {
      if (index===i) position=songs.length
      songs.push(song)
    }
  })
  return {songs,position}
}

type Progress = {index:number,id:string,time:number}

export async function restorePlayback(ids:string[], last:Partial<Progress>, known:Song[], get:(id:string)=>Promise<Song>) {
  // Validate against the original queue before removing missing tracks.
  const index=last.index ?? -1
  const matches=Number.isInteger(index) && index>=0 && ids[index]===last.id
  const {songs,position}=await resolveQueue(ids,matches?index:-1,known,get)
  const song=songs[position]
  const time=last.time ?? 0
  return {songs,position,time:song && Number.isFinite(time) && time>0 && time<song.duration ? time : 0}
}

// Keep the existing two storage keys. An idle tab must not replace another
// tab's queue on pagehide, or clear a failed restore's checkpoint.
export function playbackRecord(prefix:string, warn:()=>void) {
  const queueKey=prefix+'queue', progressKey=prefix+'progress'
  const saved=read<{ids:string[]}>(queueKey)
  const ids=Array.isArray(saved.ids) && saved.ids.every(id=>typeof id==='string') ? saved.ids : []
  const last=read<Progress>(progressKey)
  let writable=false
  let queueSnapshot=JSON.stringify({ids})
  let progressSnapshot=JSON.stringify(last)
  function unchanged(resuming=false) {
    try {
      return localStorage.getItem(queueKey)===queueSnapshot &&
        (resuming || (localStorage.getItem(progressKey) ?? '{}')===progressSnapshot)
    } catch {warn();return false}
  }
  function progress(value:Partial<Progress>, resuming=false) {
    if (!writable || !unchanged(resuming)) return
    if (!store(progressKey,value)) return warn()
    progressSnapshot=JSON.stringify(value)
  }
  function replace(next:string[], value:Partial<Progress>) {
    writable=false
    if (!store(queueKey,{ids:next}) || !store(progressKey,value)) return warn()
    queueSnapshot=JSON.stringify({ids:next})
    progressSnapshot=JSON.stringify(value)
    writable=true
  }
  function restored(songs:Song[],value:Partial<Progress>) {
    if (songs.length===ids.length) writable=true
    else if (unchanged()) replace(songs.map(s=>s.id),value)
  }
  return {ids,last,progress,replace,restored}
}

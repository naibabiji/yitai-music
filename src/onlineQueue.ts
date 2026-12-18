import { api, type Song } from './api'
import { readScript, type Source, type OnlineSong } from './lx'
import { platforms, type Platform } from './lxCatalog'

// Only copy the public display fields needed to resume. Navidrome may also return paths and tags.
export function libraryTrack({id,title,artist,album,duration,coverArt}:Song){
  return {vps:true as const,id,title,artist,album,duration,coverArt}
}
export type QueueItem = ReturnType<typeof libraryTrack> | OnlineSong
export function originLabel(song:QueueItem){
  return 'vps' in song ? 'VPS' : platforms[song.online.track.source as Platform]
}
export function isQueueItem(song:QueueItem){
  return typeof song?.id==='string' && !!song.id && ('vps' in song
    ? song.vps===true && !('online' in song)
    : !!song.online?.sourceId && !!song.online.track)
}

export function clock(seconds:number){
  return Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0')
}

export async function scriptFor(song:OnlineSong,signal:AbortSignal){
  const {sourceId,shared}=song.online
  const sources=await api<Source[]>('sources',undefined,signal)
  signal.throwIfAborted()
  const source=sources.find(s=>s.id===sourceId && !!s.shared===!!shared)
  if(!source)throw Error('原音源已移除，请重新选择音源和歌曲。')
  return readScript(source,signal)
}

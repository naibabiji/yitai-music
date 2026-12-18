import { api } from './api'
import { checkSource, type OnlineSong, type Source } from './lx'
import { availableQualities, catalogTrack, type Quality, type Platform, type Capabilities } from './lxCatalog'
import { directories, type Item } from './onlineSearch'

type Provider={sourceId:string,shared?:boolean,capabilities:Capabilities,lyricSources:Platform[]}

export function onlineEntry(song:Item,quality:Quality,source:Provider,autoQuality:boolean):OnlineSong{
  const track=catalogTrack(song,quality,source.capabilities)
  const id=song.source+':'+track.musicInfo.songmid+':'+(track.musicInfo.hash || quality)
  return {id,title:song.name,artist:song.singer,album:song.albumName||'',duration:song.duration,
    online:{autoQuality,hasLyrics:source.lyricSources.includes(song.source),sourceId:source.sourceId,shared:source.shared,track}}
}

// Rebuild the original catalog record from the queue without persisting a second copy.
function originalRecord(song:OnlineSong):Item|undefined{
  const {source,musicInfo:info}=song.online.track
  const id=String(info.songmid ?? '')
  if(!id)return
  const fields={name:song.title,singer:song.artist,albumName:song.album,duration:song.duration,
    albumId:info.albumId as string|undefined,interval:info.interval as string|undefined}
  const types=info.types as Item['types']
  if(source==='kg' && types)return {...fields,source,audioId:id,types}
  if(source==='kw')return {...fields,source,musicRid:'MUSIC_'+id,types}
  if(source==='wy')return {...fields,source,id}
}

function normalized(value:string){
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g,'')
}

function matches(a:Item,b:Item){
  return !!normalized(a.name) && !!normalized(a.singer) && a.duration>0 && b.duration>0 &&
    normalized(a.name)===normalized(b.name) && normalized(a.singer)===normalized(b.singer) &&
    Math.abs(a.duration-b.duration)<=3
}

export const retryLimit=3

// Lazy so normal playback performs no extra lookup or script initialization.
export async function* alternatives(song:OnlineSong,signal:AbortSignal){
  const original=originalRecord(song)
  if(!original)return
  const {sourceId,shared,autoQuality,track}=song.online
  const sources=await api<Source[]>('sources',undefined,signal)
  const selected=sources.find(s=>s.id===sourceId && !!s.shared===!!shared)
  const others=sources.filter(s=>s.shared && s!==selected)
  const providers:Provider[]=[]
  const quality=track.quality as Quality
  for(const source of others){
    signal.throwIfAborted()
    try{
      const {capabilities,lyricSources}=await checkSource(source,signal)
      const provider={sourceId:source.id,shared:true,capabilities,lyricSources}
      providers.push(provider)
      if(availableQualities(original,capabilities).includes(quality))
        yield onlineEntry(original,quality,provider,!!autoQuality)
    }catch{signal.throwIfAborted()}
  }
  if(selected){
    try{
      const {capabilities,lyricSources}=await checkSource(selected,signal)
      providers.unshift({sourceId,shared,capabilities,lyricSources})
    }catch{signal.throwIfAborted()}
  }
  const records=[original]
  for(const source of directories){
    if(source===original.source || !original.duration || !original.singer ||
      !providers.some(p=>autoQuality ? p.capabilities[source]?.length : p.capabilities[source]?.includes(quality)))continue
    signal.throwIfAborted()
    try{
      const result=await api<{songs:Item[]}>('onlineCatalog',{
        source,kind:'songs',query:original.name+' '+original.singer,page:1
      },AbortSignal.any([signal,AbortSignal.timeout(4000)]))
      const match=result.songs.filter(s=>s.source===source && matches(original,s))
        .sort((a,b)=>Math.abs(a.duration-original.duration)-Math.abs(b.duration-original.duration))[0]
      if(!match)continue
      records.push(match)
      for(const provider of providers){
        if(availableQualities(match,provider.capabilities).includes(quality))
          yield onlineEntry(match,quality,provider,!!autoQuality)
      }
    }catch{signal.throwIfAborted()}
  }
  if(!autoQuality)return
  for(const record of records){
    for(const provider of providers){
      for(const q of availableQualities(record,provider.capabilities)){
        if(q!==quality)yield onlineEntry(record,q,provider,true)
      }
    }
  }
}

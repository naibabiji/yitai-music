import { discard, lookup, MiB, saveMedia, touch, type Slot } from './mediaStore'
import type { OnlineSong } from './lx'

export async function openTrack(scope:string,song:OnlineSong){
  const {sourceId,shared,track}=song.online
  const id=JSON.stringify([!!shared,sourceId,track.source,track.musicInfo.songmid,track.musicInfo.hash,song.id,track.quality])
  const [audio,words]=await Promise.all([lookup(scope,'audio:'+id),lookup(scope,'lyric:'+id)])
  const lyric=await words?.entry?.blob.text().catch(()=>undefined)
  if(words && lyric)void touch(words)
  return {audio,words,lyric}
}

function version(){
  return Date.now()+'-'+Math.random()
}
export function rememberLyrics(slot:Slot|undefined,text:string){
  if(!slot)return
  if(!text.trim()){
    void lookup(slot.scope,slot.key).then(current=>{
      if(current?.prefs.generation===slot.prefs.generation)return discard(current)
    })
    return
  }
  const blob=new Blob([text],{type:'text/plain'})
  if(!text.includes('\0') && blob.size<=MiB)void saveMedia(slot,version(),blob)
}

// Playback stays on the native media element. A failed CORS read must never
// cause a working stream to fail, or turn a partial range into a cache hit.
export async function rememberAudio(slot:Slot,url:string,signal:AbortSignal){
  try{
    const res=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',cache:'force-cache',signal})
    const size=Number(res.headers.get('content-length'))
    const type=res.headers.get('content-type')?.split(';')[0] || ''
    if(res.status!==200 || res.headers.has('content-range') || !res.body ||
       !(type.startsWith('audio/') || type==='application/octet-stream') ||
       size>slot.prefs.limit*MiB){
      await res.body?.cancel()
      return
    }
    // Let the browser spool the body instead of retaining all chunks in JS.
    let bytes=0
    const body=res.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
      transform(chunk,controller){
        bytes+=chunk.byteLength
        if(bytes>slot.prefs.limit*MiB)controller.error()
        else controller.enqueue(chunk)
      }
    }))
    const blob=await new Response(body,{headers:{'Content-Type':type}}).blob()
    if(!signal.aborted && (!size || size===bytes))await saveMedia(slot,version(),blob)
  }catch{/* Browser storage and cross-origin access are optional. */}
}

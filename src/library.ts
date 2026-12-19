import { invalidateBrowse } from './browseCache'
import {api,headers,checkSession} from './api'
export type Entry={path:string,size:number,modified:number,lyrics?:Entry[],kind?:string}
export type Library={files:Entry[],size:number,free:number,dirs:string[],count:number,total:number,page:number,pages:number}

export function bytes(n:number) {
  if(n<1048576) return (n/1024).toFixed(1)+' KiB'
  return n>=1073741824 ? (n/1073741824).toFixed(2)+' GiB' : (n/1048576).toFixed(1)+' MiB'
}
export function message(e:unknown){return e instanceof Error?e.message:'请稍后重试'}

export async function scanComplete(){
  await api('scan')
  for(let i=0;i<60;i++){
    await new Promise(resolve=>setTimeout(resolve,1000))
    const state=await api<{Scanning:boolean}>('scanStatus')
    if(!state.Scanning)return true
  }
  return false
}
export async function scanLibrary(){
  return await scanComplete()?'扫描完成，已刷新曲库':'扫描还在后台运行，请稍后刷新曲库'
}

export const isLyric=(name:string)=>/\.(lrc|txt)$/i.test(name)
export async function attachLyric(song:string,file:File,replace?:Entry){
  if(!isLyric(file.name))throw Error('请选择 LRC 或 TXT 文件')
  if(replace&&extension(replace.path)!==extension(file.name))throw Error('请选择相同格式的歌词文件')
  const path=replace?.path??song.replace(/\.[^./]+$/,file.name.slice(-4).toLowerCase())
  const params=new URLSearchParams({path,song})
  if(replace){params.set('replace','1');params.set('size',String(replace.size));params.set('modified',String(replace.modified))}
  const res=await fetch('/api/upload?'+params,{
    method:'POST',headers,body:file,signal:AbortSignal.timeout(30000)
  })
  checkSession(res.status)
  if(!res.ok)throw Error((await res.json()).error||'歌词上传失败')
  invalidateBrowse()
}

export type Versions={
  song:import('./api').Song & {path:string}
  embedded:import('./lyrics').Lyrics[]|null
  indexed:boolean
  texts:Record<string,string>
}
export const lyricKey=(prefix:string,id:string)=>prefix+'lyric:'+id
export const extension=(path:string)=>path.slice(-3).toLowerCase()

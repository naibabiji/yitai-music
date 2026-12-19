import {closeTrack,decodeTrack,openTrack} from '@mgz-dev/alac'
import {CustomSource,Input,WAVE} from 'mediabunny'

// Present decoded sample ranges as PCM WAV without buffering a second full song.
export async function alacInput(file:File){
  const track=openTrack(new Uint8Array(await file.arrayBuffer()))
  if(!track)throw Error()
  const {channels,bits,samples,bytesPerSample:stride,sampleRate}=track
  const size=samples*stride
  if(![16,24].includes(bits)||![1,2].includes(channels)||stride!==channels*bits/8||!size||size>0xffffffff-36){
    closeTrack(track)
    throw Error()
  }
  const header=new DataView(new ArrayBuffer(44))
  header.setUint32(0,0x52494646) // RIFF
  header.setUint32(4,size+36,true)
  header.setUint32(8,0x57415645) // WAVE
  header.setUint32(12,0x666d7420) // fmt
  header.setUint32(16,16,true)
  header.setUint16(20,1,true)
  header.setUint16(22,channels,true)
  header.setUint32(24,sampleRate,true)
  header.setUint32(28,sampleRate*stride,true)
  header.setUint16(32,stride,true)
  header.setUint16(34,bits,true)
  header.setUint32(36,0x64617461) // data
  header.setUint32(40,size,true)
  const source=new CustomSource({
    getSize:()=>size+44,
    prefetchProfile:'fileSystem',
    read(start,end){
      const result=new Uint8Array(end-start)
      if(start<44)result.set(new Uint8Array(header.buffer,start,Math.min(end,44)-start))
      if(end>44){
        const offset=Math.max(start-44,0)
        const from=Math.floor(offset/stride)
        const count=Math.ceil((end-44)/stride)-from
        const pcm=decodeTrack(track,from,count)
        if(pcm.length!==count*stride)throw Error()
        result.set(pcm.subarray(offset%stride,end-44-from*stride),Math.max(44-start,0))
      }
      return result
    },
    dispose:()=>closeTrack(track)
  })
  return new Input({source,formats:[WAVE]})
}

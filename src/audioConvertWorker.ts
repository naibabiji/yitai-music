import {BlobSource, BufferTarget, Conversion, ADTS, MP3, MP4, OGG, QTFF, FLAC, Input, Mp4OutputFormat, Output, WAVE, canEncodeAudio} from 'mediabunny'

export type ConversionPolicy='lossless'|'higher'|'all'
type Job={file:File,kbps:number,policy:ConversionPolicy}

// One worker per song. Termination also releases the codec and its temporary buffers.
self.onmessage=async ({data:{file,kbps,policy}}:MessageEvent<Job>)=>{
  const original=new Input({source:new BlobSource(file),formats:[FLAC,WAVE,MP4,QTFF,OGG,MP3,ADTS]})
  let input:Input=original
  let failure='无法读取音频，请检查文件是否完整或选择原样上传'
  try{
    const source=await original.getPrimaryAudioTrack()
    if(!source)throw Error()
    const alac=await source.getInternalCodecId()==='alac'
    const codec=alac?'alac':await source.getCodec()
    if(!codec)throw Error()
    const lossless=alac||codec==='flac'||codec.startsWith('pcm-')
    if(policy==='higher'){
      failure='无法确定音轨平均码率，请选择其他转换策略'
      const {averageBitrate}=await source.computePacketStats()
      if(!Number.isFinite(averageBitrate)||averageBitrate<=0)throw Error()
      if(Math.round(averageBitrate/1000)<=kbps){
        self.postMessage({keep:true})
        return
      }
    }else if(policy==='lossless'&&!lossless){
      self.postMessage({keep:true})
      return
    }
    self.postMessage({progress:0})
    if(alac){
      failure='无法解码 ALAC，仅支持 16 或 24 位单声道、立体声，请尝试原样上传'
      const {alacInput}=await import('./alacInput')
      input=await alacInput(file)
    }
    const track=alac?await input.getPrimaryAudioTrack():source
    if(!track)throw Error()
    failure='当前浏览器无法解码此文件，请用 HTTPS 打开新版浏览器或选择原样上传'
    if(!await track.canDecode())throw Error()
    const bitrate=kbps*1000
    const numberOfChannels=Math.min(2,await track.getNumberOfChannels())
    const sampleRate=(await track.getSampleRate())===44100?44100:48000
    failure='无法加载 AAC 编码器，请刷新重试或选择原样上传'
    if(!await canEncodeAudio('aac',{bitrate,numberOfChannels,sampleRate})){
      const {registerAacEncoder}=await import('@mediabunny/aac-encoder')
      registerAacEncoder()
    }
    const output=new Output({target:new BufferTarget(),format:new Mp4OutputFormat({fastStart:'in-memory'})})
    const conversion=await Conversion.init({
      input,output,audio:{forceTranscode:true,codec:'aac',bitrate,numberOfChannels,sampleRate},
      tags:async()=>{
        const {raw,images=[],...tags}=await original.getMetadataTags()
        // FLAC picture type 0 is common. The MP4 writer only emits front covers.
        const cover=images.find(i=>i.kind==='coverFront')??images.find(i=>i.kind==='unknown')
        return {...tags,images:cover?[{...cover,kind:'coverFront' as const}]:[]}
      }
    })
    if(!conversion.isValid)throw Error()
    failure='本地转换失败，请检查文件或选择原样上传'
    conversion.onProgress=value=>self.postMessage({progress:Math.round(value*100)})
    await conversion.execute()
    const data=output.target.buffer
    if(!data?.byteLength)throw Error()
    // Compare the final container, including tags and cover art, before renaming.
    if(data.byteLength>file.size){
      self.postMessage({keep:true,larger:true})
      return
    }
    self.postMessage({file:new File([data],file.name.replace(/\.[^.]+$/,'.m4a'),{type:'audio/mp4'})})
  }catch{
    self.postMessage({error:failure})
  }finally{
    if(input!==original)input.dispose()
    original.dispose()
  }
}

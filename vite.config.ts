import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import vue from '@vitejs/plugin-vue'
export default defineConfig({
  plugins:[vue(),{
    name:'diagnostic-audio',
    generateBundle(){
      // 30 s of quiet mono PCM, 12 kHz × 16 bits = 192 kbps.
      const wav=Buffer.alloc(44+30*24000)
      wav.write('RIFF')
      wav.writeUInt32LE(wav.length-8,4)
      wav.write('WAVEfmt ',8)
      wav.writeUInt32LE(16,16)
      wav.writeUInt16LE(1,20)
      wav.writeUInt16LE(1,22)
      wav.writeUInt32LE(12000,24)
      wav.writeUInt32LE(24000,28)
      wav.writeUInt16LE(2,32)
      wav.writeUInt16LE(16,34)
      wav.write('data',36)
      wav.writeUInt32LE(wav.length-44,40)
      for(let i=44;i<wav.length;i+=2) wav.writeInt16LE(Math.round(120*Math.sin((i-44)*Math.PI/30)),i)
      this.emitFile({type:'asset',fileName:'netcheck/sample.wav',source:wav})
    }
  },{
    name:'audio-conversion-notices',
    generateBundle(){
      const read=(path:string)=>readFileSync('node_modules/'+path,'utf8')
      const encoder='@mediabunny/aac-encoder/'
      const version=JSON.parse(read(encoder+'package.json')).version
      const source=[
        '@mgz-dev/alac (MIT)',read('@mgz-dev/alac/LICENSE'),read('@mgz-dev/alac/NOTICE'),
        'Mediabunny and @mediabunny/aac-encoder '+version+' (MPL-2.0)',
        'Source: https://registry.npmjs.org/mediabunny/-/mediabunny-'+version+'.tgz',
        'Source: https://registry.npmjs.org/@mediabunny/aac-encoder/-/aac-encoder-'+version+'.tgz',
        'Corresponding audio sources: https://github.com/naibabiji/yitai-music/releases/tag/v1.1.2',
        read('mediabunny/LICENSE'),read(encoder+'README.md'),
        read(encoder+'licenses/ffmpeg/LICENSE.md'),read(encoder+'licenses/ffmpeg/COPYING.LGPLv2.1')
      ].join('\n\n')
      this.emitFile({type:'asset',fileName:'audio-licenses.txt',source})
    }
  }],
  // The library worker needs root scope and a new URL when its code changes.
  worker:{format:'es',rollupOptions:{output:{
    entryFileNames:chunk=>chunk.name==='mediaWorker'?'media-worker-[hash].js':'assets/[name]-[hash].js'
  }}},
  build:{rollupOptions:{
    input:{netcheck:'netcheck/index.html',index:'index.html',online:'online/index.html','audio-worker':'src/onlineWorker.ts'},
    output:{entryFileNames:chunk=>chunk.name==='audio-worker'?'online/audio-worker.js':'assets/[name]-[hash].js'}
  }}
})

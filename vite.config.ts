import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import vue from '@vitejs/plugin-vue'
export default defineConfig({
  plugins:[vue(),{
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
        'Corresponding audio sources: https://github.com/naibabiji/yitai-music/releases/tag/v1.0.2',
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
    input:{index:'index.html',online:'online/index.html','audio-worker':'src/onlineWorker.ts'},
    output:{entryFileNames:chunk=>chunk.name==='audio-worker'?'online/audio-worker.js':'assets/[name]-[hash].js'}
  }}
})

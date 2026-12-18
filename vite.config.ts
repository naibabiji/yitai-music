import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
export default defineConfig({
  plugins:[vue()],
  // The library worker needs root scope and a new URL when its code changes.
  worker:{format:'es',rollupOptions:{output:{
    entryFileNames:chunk=>chunk.name==='mediaWorker'?'media-worker-[hash].js':'assets/[name]-[hash].js'
  }}},
  build:{rollupOptions:{
    input:{index:'index.html',online:'online/index.html','audio-worker':'src/onlineWorker.ts'},
    output:{entryFileNames:chunk=>chunk.name==='audio-worker'?'online/audio-worker.js':'assets/[name]-[hash].js'}
  }}
})

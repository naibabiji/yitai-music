<script setup lang="ts">
import {ref,watch} from 'vue'
const props=defineProps<{page:number,total:number,size:number}>()
const emit=defineEmits<{turn:[page:number],resize:[size:number]}>()
const target=ref(props.page)
watch(()=>props.page,n=>target.value=n)
</script>

<template>
  <div class="song-pages">
    <span>共 {{total}} 首</span>
    <select :value="size" aria-label="每页歌曲数" @change="emit('resize', Number(($event.target as HTMLSelectElement).value))">
      <option v-for="n in [50,100,200]" :key="n" :value="n">每页 {{n}} 首</option>
    </select>
    <form v-if="total>size" @submit.prevent="emit('turn',target)">
      <button type="button" :disabled="page===1" @click="emit('turn',page-1)">上一页</button>
      <input v-model.number="target" type="number" aria-label="跳转页码" min="1" :max="Math.ceil(total/size)" required>
      <span>/ {{Math.ceil(total/size)}} 页</span>
      <button>跳转</button>
      <button type="button" :disabled="page*size>=total" @click="emit('turn',page+1)">下一页</button>
    </form>
  </div>
</template>
<style scoped>
.song-pages,form{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.song-pages{font-size:14px;color:var(--muted);margin:12px 0;justify-content:space-between}
form{gap:6px}
input,select{width:auto;font:inherit;color:inherit;background:var(--paper);border:1px solid var(--line);border-radius:8px;padding:7px}
input{width:4.5em;text-align:center}
button{color:var(--blue);min-height:40px}
@media(max-width:540px){form{width:100%;justify-content:space-between}input{width:3.5em}}
</style>

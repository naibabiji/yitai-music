<script setup lang="ts">
import { ref } from 'vue'
import { FolderPlus } from '@lucide/vue'
import { api } from './api'

defineProps<{label:string,dirs:string[],all?:boolean,disabled:boolean}>()
const directory=defineModel<string|null>({required:true})
const emit=defineEmits<{created:[dir:string]}>()
const creating=ref(false), saving=ref(false), name=ref(''), error=ref('')
async function create(){
  if(saving.value || !name.value.trim())return
  saving.value=true
  error.value=''
  try{
    const dir=await api<string>('folder',{parent:directory.value??'',name:name.value.trim()})
    emit('created',dir)
    directory.value=dir
    name.value=''
    creating.value=false
  }catch(e){error.value=e instanceof Error?e.message:'创建失败'}
  finally{saving.value=false}
}
</script>
<template>
  <div class="picker">
    <div class="caption"><span>{{label}}</span>
      <button :disabled="disabled || saving" @click="creating=!creating;error=''">
        <FolderPlus :size="16"/>{{creating?'取消新建':'新建文件夹'}}
      </button>
    </div>
    <select v-model="directory" :aria-label="label" :disabled="disabled || saving">
      <option v-if="all" :value="null">全部文件夹</option>
      <option v-else-if="directory===null" disabled :value="null">请选择目标文件夹</option>
      <option value="">曲库根目录</option>
      <option v-for="dir in dirs" :key="dir" :value="dir">{{dir}}</option>
    </select>
    <form v-if="creating" @submit.prevent="create">
      <small>创建位置 · {{directory||'曲库根目录'}}</small>
      <div class="caption">
        <input v-model="name" aria-label="新文件夹名称" placeholder="输入文件夹名称" :disabled="saving" required>
        <button type="submit" :disabled="disabled || saving || !name.trim()">创建</button>
      </div>
      <p role="alert" v-if="error">{{error}}</p>
    </form>
  </div>
</template>
<style scoped>
.picker{margin:10px 0}
.caption{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:14px}
button{color:var(--blue);gap:4px}
select{width:100%;height:42px;padding:0 10px;background:transparent;border:1px solid var(--line);border-radius:10px;color:inherit;font:inherit}
form{margin:10px 0}
small{display:block;overflow-wrap:anywhere;margin-bottom:6px}
</style>

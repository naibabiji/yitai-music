<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { api } from './api'
import SourceImport from './SourceImport.vue'

import { scriptLimit } from './lxLimits'
import { discoverResolver, checkSource, type Source } from './lx'
const props=withDefaults(defineProps<{admin:boolean,allowImport?:boolean}>(),{allowImport:true})
const lifetime = new AbortController()
onUnmounted(() => lifetime.abort())
const checked = ref('')
const platforms = ref<string[]>([])

function inspect(source:Source) {
  return request(async () => {
    checked.value = source.id
    platforms.value = []
    const result = await checkSource(source,lifetime.signal)
    platforms.value = result.platforms
    if (result.warning) return '已识别平台，但有请求未完成。' + result.warning
    return result.network ? '联网初始化通过，未验证实际播放' : '初始化通过，仅核对脚本声明，未验证播放'
  })
}

const sources = ref<Source[]>([])
const busy = ref(false)
const loaded = ref(false)
const message = ref('')

async function request(operation: () => Promise<string>) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try {
    message.value = await operation()
  } catch (error) {
    message.value = error instanceof Error ? error.message : '操作失败，请重试'
  } finally {
    busy.value = false
  }
}

function load() {
  return request(async () => {
    sources.value = await api<Source[]>('sources')
    loaded.value = true
    return ''
  })
}
onMounted(load)

function add(input: File | string) {
  return request(async () => {
    if(props.admin && typeof input==='string'){
      const {name,script}=await api<{name:string,script:string}>('downloadSource',{url:input})
      if(lifetime.signal.aborted)return ''
      input=new File([script],name,{type:'application/javascript'})
    }
    if (typeof input !== 'string' && input.size > scriptLimit) throw Error('脚本不能超过 4 MiB')
    const body = new FormData()
    const meta = typeof input === 'string' ? {url: input} : {name: input.name}
    let resolver:string|undefined
    let failed=false
    if(props.admin) {
      try {resolver=await discoverResolver(input,lifetime.signal)}
      catch {failed=true}
      if(lifetime.signal.aborted)return ''
    }
    body.append('confirmed', JSON.stringify({...meta,shared:props.admin,resolver}))
    if (typeof input !== 'string') body.append('script', input)
    const saved = await api<Source>('addSource', body)
    const index=sources.value.findIndex(item=>item.id===saved.id)
    if (index<0) sources.value.push(saved)
    else sources.value[index]=saved
    if (failed) return '共享音源已保存，但检查失败。请检查后重新添加。'
    if (index>=0) return saved.shared ? '已更新共享音源' : '已保存过该音源'
    return saved.shared ? '已为获授权的账号添加音源' : '音源已保存'
  })
}

function remove({id,shared}: Source) {
  return request(async () => {
    await api('removeSource', {id,shared})
    sources.value = sources.value.filter(item => item.id !== id)
    return shared ? '已移除共享音源' : '已从当前账号移除音源'
  })
}
</script>

<template>
  <p v-if="allowImport!==false">支持导入洛雪音乐（LX Music）兼容的自定义音源脚本，不保证稳定性。</p>
  <SourceImport :shared="admin" v-if="loaded && allowImport!==false" :disabled="busy" @confirmed="add"/>
  <button v-else-if="!loaded && !busy" @click="load">重新加载</button>
  <p role="status">{{ busy ? '处理中…' : message }}</p>
  <p v-if="loaded && !sources.length">尚未添加音源</p>
  <div v-for="source in sources" :key="source.id">
    <section>
      <span>{{ source.shared ? '共享' : '个人' }}</span>
      <span>{{ source.name || source.url?.split(/[?#]/)[0] }}</span>
      <ul v-if="checked===source.id && platforms.length">
        <li v-for="platform in platforms" :key="platform">{{platform}}</li>
      </ul>
    </section>
    <button :disabled="busy" @click="inspect(source)">检查</button>
    <button v-if="admin || !source.shared" :disabled="busy" @click="remove(source)">移除</button>
  </div>
</template>

<style scoped>
p{font-size:14px;line-height:1.6;margin:12px 0}
div{display:flex;align-items:center;justify-content:space-between;gap:12px;border-top:1px solid var(--line)}
section{flex:1;min-width:0;overflow-wrap:anywhere}
ul{font-size:13px;line-height:1.6;padding-left:16px;color:var(--muted)}
button{color:var(--blue)}
div button:last-child{color:var(--danger)}
</style>

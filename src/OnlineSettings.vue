<script setup lang="ts">
import { ref } from 'vue'
import { Settings, ArrowLeft, X, Database, Radio, ChevronRight } from '@lucide/vue'
import AccountTools from './AccountTools.vue'
import CacheSettings from './CacheSettings.vue'
import SourceSettings from './SourceSettings.vue'
import type { Account } from './api'
import { onlineScope } from './mediaStore'

const {account}=defineProps<{account:Account}>()
const emit=defineEmits<{refresh:[],stop:[],logout:[],changed:[]}>()
const dialog=ref<HTMLDialogElement>()
const panel=ref<'在线音乐设置'|'在线音源'|'在线缓存'|'修改密码'>('在线音乐设置')
function show(next:typeof panel.value){
  if(panel.value==='在线音源')emit('refresh')
  panel.value=next
  dialog.value?.scrollTo(0,0)
  if(!dialog.value?.open)dialog.value?.showModal()
}
function close(){
  if(panel.value==='在线音源')emit('refresh')
  panel.value='在线音乐设置'
}
defineExpose({sources:()=>show('在线音源')})
</script>

<template>
  <button aria-label="设置" title="在线音乐设置" @click="show('在线音乐设置')"><Settings/></button>
  <dialog ref="dialog" aria-labelledby="online-title" @close="close">
    <div class="title">
      <button v-if="panel!=='在线音乐设置'" aria-label="返回设置" @click="show('在线音乐设置')"><ArrowLeft/></button>
      <h2 id="online-title">{{panel}}</h2>
      <button aria-label="关闭设置" @click="dialog?.close()"><X/></button>
    </div>
    <SourceSettings :allow-import="account.permissions?.import" v-if="panel==='在线音源'" :admin="account.admin"/>
    <CacheSettings v-else-if="panel==='在线缓存'" online :scope="onlineScope(account.scope)" @stop="emit('stop')"/>
    <AccountTools v-else-if="panel==='修改密码'" :users="false" @changed="emit('changed')"/>
    <template v-else>
      <p>{{account.username}} · {{account.admin?'管理员':'普通用户'}}</p>
      <div class="panels">
        <button @click="show('在线音源')"><Radio/>音源管理<ChevronRight/></button>
        <button @click="show('在线缓存')"><Database/>在线缓存<ChevronRight/></button>
      </div>
      <h3>在线播放与显示</h3>
      <slot/>
      <div class="actions">
        <button v-if="account.permissions?.password!==false" @click="show('修改密码')">修改密码</button>
        <button @click="emit('logout')">退出登录</button>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
dialog{width:min(450px,94vw);max-height:90dvh;border:0;padding:18px 22px;border-radius:22px;color:inherit;box-shadow:0 14px 60px #39195533}
dialog::backdrop{background:#29154677}
.title,.actions,.panels button,:slotted(label){display:flex;align-items:center;justify-content:space-between;min-height:46px;gap:8px}
.title h2{margin:0 auto 0 0;font-size:21px}
h3,.panels button,.actions button{color:var(--blue)}
p,h3{font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.panels{margin-top:18px;display:grid;gap:6px}
.panels button{padding:0 12px;background:var(--tint);border-radius:12px}
.panels svg:last-child{margin-left:auto;width:16px}
.actions{margin-top:16px;border-top:1px solid var(--line);padding-top:8px}
</style>

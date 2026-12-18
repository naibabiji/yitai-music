<script setup lang="ts">
import { ref } from 'vue'
import { api } from './api'
const props=defineProps<{users:boolean}>()
const emit=defineEmits<{changed:[]}>()
const current=ref(''), password=ref(''), confirm=ref(''), name=ref('')
const status=ref(''),busy=ref(false)
const accounts=ref<{userName:string,isAdmin:boolean}[]>([])
async function list(){
  try {accounts.value=await api('users')}
  catch{status.value='账号列表不可用，请重新登录'}
}
if(props.users) void list()
async function submit(){
  if(password.value!==confirm.value){status.value='两次密码不一致';return}
  busy.value=true
  try {
    if(props.users){
      await api('create',{username:name.value,password:password.value})
      status.value='已添加普通用户'
      name.value=''
      await list()
    }else{
      await api('password',{current:current.value,password:password.value})
      window.alert('密码已更新，请重新登录。')
      emit('changed')
    }
    current.value=password.value=confirm.value=''
  }catch(e){status.value=e instanceof Error?e.message:'操作失败，请重试'}
  finally{busy.value=false}
}
</script>
<template>
  <div v-if="users">
    <p v-for="u in accounts" :key="u.userName">{{ u.userName }} · {{ u.isAdmin?'管理员':'普通用户' }}</p>
    <h3>添加普通用户</h3>
    <p>新用户可收听本曲库，不能管理文件或其他账号。</p>
  </div>
  <p v-else>修改后各设备需要重新登录播放器。</p>
  <form @submit.prevent="submit">
    <label v-if="users">新用户名<input v-model="name" autocomplete="off" required></label>
    <label v-else>当前密码<input v-model="current" type="password" autocomplete="current-password" required></label>
    <label>新密码<input v-model="password" type="password" autocomplete="new-password" required></label>
    <label>确认新密码<input v-model="confirm" type="password" autocomplete="new-password" required></label>
    <p role="status">{{status}}</p>
    <button class="primary" :disabled="busy">{{users?'添加用户':'更新密码'}}</button>
  </form>
</template>
<style scoped>
label{display:block;margin:16px 0}
p{font-size:14px;overflow-wrap:anywhere;margin:6px 0}
</style>

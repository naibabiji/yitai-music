<script setup lang="ts">
import { ref } from 'vue'
import { api, type Permissions } from './api'
const props=defineProps<{users:boolean}>()
const emit=defineEmits<{changed:[]}>()
const current=ref(''), password=ref(''), confirm=ref(''), name=ref('')
const status=ref(''),busy=ref(false)
type User={id:string,userName:string,isAdmin:boolean,permissions:Permissions}
const accounts=ref<User[]>([])
const dirs=ref<string[]>([])
const editing=ref<User>()
const defaults=():Permissions=>({restricted:false,folders:[],online:true,shared:true,import:true,password:true,favorites:true,playlists:true})
const rights=ref(defaults())
function edit(u?:User){
  editing.value=u
  rights.value=u?{...u.permissions,folders:[...u.permissions.folders]}:defaults()
  name.value=password.value=confirm.value=status.value=''
}
async function folders(){
  try { dirs.value=(await api<{dirs:string[]}>('folders')).dirs.filter(Boolean) }
  catch {status.value='目录读取失败，请重新打开用户管理'}
}
async function list(){
  try {accounts.value=await api('users')}
  catch{status.value='账号列表不可用，请重新登录'}
}
if(props.users){void list();void folders()}
async function submit(){
  if(password.value!==confirm.value){status.value='两次密码不一致';return}
  busy.value=true
  try {
    if(props.users){
      if(editing.value){
        await api('permissions',{id:editing.value.id,permissions:rights.value})
        edit()
        status.value='权限已保存，该用户需要重新登录'
      }else{
        await api('create',{username:name.value,password:password.value,permissions:rights.value})
        edit()
        status.value='已添加普通用户'
      }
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
    <div class="user" v-for="u in accounts" :key="u.id">
      <p>{{ u.userName }} · {{ u.isAdmin?'管理员':'普通用户' }}</p>
      <button v-if="!u.isAdmin" :disabled="busy" :aria-label="'配置 '+u.userName+' 的权限'" @click="edit(u)">权限</button>
    </div>
    <h3>{{ editing ? editing.userName+' 的权限' : '添加普通用户' }}</h3>
    <p>普通用户不能管理文件或其他账号。目录限制仅在本播放器生效，请勿公开 Navidrome 原生入口。</p>
  </div>
  <p v-else>修改后各设备需要重新登录播放器。</p>
  <form @submit.prevent="submit">
    <template v-if="!editing">
    <label v-if="users">新用户名<input v-model="name" autocomplete="off" required></label>
    <label v-else>当前密码<input v-model="current" type="password" autocomplete="current-password" required></label>
    <label>新密码<input v-model="password" type="password" autocomplete="new-password" required></label>
    <label>确认新密码<input v-model="confirm" type="password" autocomplete="new-password" required></label>
    </template>
    <fieldset v-if="users" :disabled="busy">
      <legend>可访问曲库</legend>
      <label><input type="checkbox" v-model="rights.restricted">仅允许指定目录</label>
      <template v-if="rights.restricted">
        <p>包含子目录。未勾选目录时无法收听私人曲库。</p>
        <div class="dirs">
          <label v-for="dir in new Set([...dirs,...rights.folders])" :key="dir">
            <input type="checkbox" v-model="rights.folders" :value="dir">{{dir}}{{dirs.includes(dir)?'':'（不可用）'}}
          </label>
          <p v-if="!dirs.length">暂无可选目录</p>
        </div>
      </template>
      <p v-else>可收听全部目录和根目录中的歌曲。</p>
      <h4>账号功能</h4>
      <label><input type="checkbox" v-model="rights.online">在线音乐</label>
      <div v-if="rights.online" class="sources">
        <label><input type="checkbox" v-model="rights.shared">使用共享音源</label>
        <label><input type="checkbox" v-model="rights.import">添加个人音源</label>
      </div>
      <label><input type="checkbox" v-model="rights.password">修改密码</label>
      <label><input type="checkbox" v-model="rights.favorites">收藏歌曲</label>
      <label><input type="checkbox" v-model="rights.playlists">使用和创建歌单</label>
    </fieldset>
    <p role="status">{{status}}</p>
    <button class="primary" :disabled="busy">{{editing?'保存权限':users?'添加用户':'更新密码'}}</button>
    <button v-if="editing" type="button" :disabled="busy" @click="edit()">取消</button>
  </form>
</template>
<style scoped>
label{display:block;margin:16px 0}
p{font-size:14px;overflow-wrap:anywhere;margin:6px 0}
.user,fieldset label{display:flex;align-items:center;gap:10px;min-height:40px;margin:0;overflow-wrap:anywhere}
.user{justify-content:space-between;border-bottom:1px solid var(--line)}
.user button,legend{color:var(--blue);flex:none}
fieldset{min-width:0;border:1px solid var(--line);border-radius:12px;margin:16px 0;padding:8px 12px}
fieldset input{flex:none;width:18px;height:18px;margin:0;accent-color:var(--blue)}
.dirs{max-height:175px;overflow:auto;border-bottom:1px solid var(--line)}
.sources{padding-left:24px}
h3{overflow-wrap:anywhere}
h4{margin:14px 0 4px}
</style>

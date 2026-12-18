import { createApp } from 'vue'
import OnlineApp from './OnlineApp.vue'
import { api, bindAccount, type Account } from './api'
import { registerOnlineMedia } from './onlineMedia'
import './style.css'

api<Account>('session').then(account=>{
  if(!account.online) return location.replace('/')
  bindAccount(account)
  registerOnlineMedia()
  createApp(OnlineApp,{account}).mount('#app')
}).catch(()=>location.replace('/'))

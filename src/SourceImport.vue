<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ disabled?: boolean, shared?:boolean }>()
const emit = defineEmits<{ confirmed: [source: File | string] }>()
const dialog = ref<HTMLDialogElement>()
const link = ref<HTMLInputElement>()
const pending = ref<File | string>()

function open() {
  pending.value = undefined
  if (link.value) link.value.value = ""
  dialog.value?.showModal()
}

function select(source?: File | string) {
  if (!source) return
  pending.value = source
  dialog.value?.scrollTo(0, 0)
}

function confirm() {
  const source = pending.value
  if (!source || !dialog.value?.open) return
  pending.value = undefined
  dialog.value.close()
  emit('confirmed', source)
}
</script>

<template>
  <button type="button" :disabled="disabled" @click="open">添加音源</button>
  <dialog ref="dialog" aria-labelledby="source-title" @close="pending = undefined">
    <template v-if="!pending">
      <h2 id="source-title">添加音源</h2>
      <label>音源脚本链接<input ref="link" type="url" placeholder="https://" required /></label>
      <button type="button" class="primary" @click="link?.reportValidity() && select(link.value.trim())">使用链接</button>
      <label>或选择 LX 脚本文件<input type="file" accept=".js" @change="select(($event.target as HTMLInputElement).files?.[0])" /></label>
      <button type="button" @click="dialog?.close()">取消</button>
    </template>
    <template v-else>
      <h2 id="source-title">添加音源前的免责声明</h2>
      <p class="source">{{ typeof pending === 'string' ? pending : pending.name }}</p>
      <p v-if="shared && typeof pending==='string'">VPS 会从公网 HTTPS 直链下载一次脚本，按文件保存。更新时请重新导入。下载站点可看到 VPS 的 IP 地址。</p>
      <p v-if="shared">确认后浏览器会在隔离环境中检查音源并识别取址接口。获授权的账号可以读取脚本并使用音源。请勿添加含私人密钥的内容。</p>
      <p v-else>确认后，链接或脚本文件将保存在服务器上，供当前账号跨设备使用。</p>
      <p>该音源由第三方提供。一台音乐无法保证脚本安全、内容已获授权或服务持续可用。</p>
      <p>检查和点播时，本站服务器可能代为请求临时令牌和播放地址，能看到临时令牌、歌曲标识、脚本发送的参数和返回的地址。HTTP 接口传输未加密。音频由浏览器直接加载。</p>
      <p>检查音源时，浏览器会直接访问第三方服务。对方可看到你的 IP 地址和脚本发送的信息。请只添加你信任的音源，遵守服务条款，仅播放你有权使用的内容。</p>
      <div>
        <button type="button" @click="dialog?.close()">取消</button>
        <button type="button" class="primary" @click="confirm">我已了解，确认添加</button>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
dialog{width:min(430px,94vw);max-height:90dvh;border:0;border-radius:22px;background:var(--paper);color:inherit;padding:22px}
dialog::backdrop{background:#14214066}
h2{font-size:19px;margin:0 0 16px}
input,label,p{display:block;width:100%;margin:12px 0;line-height:1.65}
input,.source{background:var(--canvas);border:1px solid var(--line);border-radius:10px;padding:9px;overflow-wrap:anywhere}
div{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}
</style>

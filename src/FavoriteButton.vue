<script setup lang="ts">
import { Heart } from '@lucide/vue'
defineProps<{ liked: boolean, ready: boolean, busy: boolean }>()
</script>

<template>
  <button class="favorite" :disabled="busy" :aria-pressed="liked"
    :aria-label="!ready ? '重新同步收藏' : liked ? '取消喜欢' : '加入我喜欢'"
    :title="!ready ? '重新同步收藏' : liked ? '取消喜欢' : '加入我喜欢'">
    <Heart :fill="liked ? 'currentColor' : 'none'"/>
  </button>
</template>

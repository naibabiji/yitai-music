<script setup lang="ts">
import { Folder, ArrowLeft, ChevronRight, Disc3, Mic2, Music2, ListMusic, RefreshCw } from '@lucide/vue'
import type { Album, Artist, Category, Playlist, connect } from './api'
import type { Page } from './catalog'
import Cover from './Cover.vue'

withDefaults(defineProps<{
  playlists?: boolean
  page: Page
  list: Category
  error: string
  loading: boolean
  load: ReturnType<typeof connect>['cover']
}>(),{playlists:true})
defineEmits<{
  category: [category: Category]
  back: []
  refresh: []
  album: [album: Album]
  artist: [artist: Artist]
  playlist: [playlist: Playlist]
  folder: [path:string, recursive?:boolean]
  more: []
}>()
const tabs = [
  { key: 'song', name: '歌曲', icon: Music2 },
  { key: 'album', name: '专辑', icon: Disc3 },
  { key: 'artist', name: '歌手', icon: Mic2 },
  { key: 'playlist', name: '歌单', icon: ListMusic },
  { key: 'folder', name: '文件夹', icon: Folder },
] as const
</script>

<template>
  <div class="categories" v-if="!page.album && !page.artist && !page.playlist" role="group" aria-label="浏览分类">
    <button v-for="tab in tabs.filter(t=>playlists!==false||t.key!=='playlist')" :key="tab.key" :aria-pressed="page.category===tab.key"
      @click="$emit('category', tab.key)"><component :is="tab.icon"/>{{ tab.name }}</button>
  </div>
  <template v-else>
    <div class="detail-actions">
      <button class="back" @click="$emit('back')"><ArrowLeft/>返回{{ page.playlist ? '歌单列表' : page.album && page.artist ? '歌手页' : page.artist ? '歌手列表' : '专辑列表' }}</button>
      <slot v-if="page.album || page.playlist"/>
    </div>
    <section class="detail" v-if="page.album || page.playlist">
      <Cover :id="page.album?.coverArt || page.playlist?.coverArt" :load="load"/>
      <div>
        <small>{{ page.album ? '专辑' : '歌单' }}</small>
        <h1>{{ page.album?.name || page.playlist?.name }}</h1>
        <p><span v-if="page.album">{{ page.album.artist }} · </span>{{ page.album?.songCount ?? page.playlist?.songCount }} 首<span v-if="page.album?.year"> · {{ page.album.year }}</span></p>
      </div>
    </section>
    <slot v-if="page.playlist" name="manage"/>
    <h1 class="artist-name" v-if="page.artist && !page.album">{{ page.artist.name }}</h1>
  </template>
  <p v-if="error" role="alert" class="sync-error">{{ error }}<button :disabled="loading" @click="$emit('more')">重试加载</button></p>
  <template v-if="page.folder">
    <div class="folder-bar">
      <button @click="$emit('folder','')">曲库根目录</button>
      <template v-for="(part,i) in page.folder.path.split('/').filter(Boolean)" :key="i">
        <ChevronRight :size="15"/>
        <button @click="$emit('folder',page.folder!.path.split('/').slice(0,i+1).join('/'))">{{ part }}</button>
      </template>
      <span v-if="page.query">搜索结果</span>
    </div>
    <div class="artists" v-if="!page.query">
      <button class="artist" v-for="[name,count] in page.folder.children" :key="name"
        @click="$emit('folder',page.folder!.prefix+name)">
        <Folder/><span class="info"><strong>{{ name }}</strong><small>共 {{ count }} 首</small></span><ChevronRight/>
      </button>
    </div>
    <div class="heading folder-actions" v-if="page.songs.length || page.folder.children.length">
      <span>{{ page.songs.length }} 首</span>
      <label v-if="!page.query && page.folder.children.length"><input type="checkbox" :checked="page.folder.recursive"
        @change="$emit('folder',page.folder!.path,!page.folder!.recursive)">包含子文件夹</label>
      <slot/>
    </div>
  </template>
  <template v-else-if="list==='album'">
    <h1 v-if="!page.artist" class="section-title">{{ page.query ? '相关专辑' : '全部专辑' }}</h1>
    <div class="albums">
      <button v-for="album in page.albums" :key="album.id" class="record" @click="$emit('album',album)">
        <Cover :id="album.coverArt" :load="load" thumbnail/>
        <strong :title="album.name">{{ album.name }}</strong>
        <small>{{ album.artist }} · {{ album.songCount }} 首</small>
      </button>
    </div>
  </template>
  <template v-else-if="list==='playlist'">
    <div class="heading"><h1>{{ page.query ? '相关歌单' : '我的歌单' }}</h1><slot name="manage"/></div>
    <div class="artists">
      <button v-for="playlist in page.playlists" :key="playlist.id" class="artist playlist" @click="$emit('playlist',playlist)">
        <Cover :id="playlist.coverArt" :load="load" thumbnail/>
        <span class="info"><strong>{{ playlist.name }}</strong><small>{{ playlist.songCount }} 首</small></span>
        <ChevronRight/>
      </button>
    </div>
  </template>
  <template v-else-if="list==='artist'">
    <h1 class="section-title">{{ page.query ? '相关歌手' : '全部歌手' }}</h1>
    <div class="artists">
      <button v-for="artist in page.artists" :key="artist.id" class="artist" @click="$emit('artist',artist)">
        <span class="initial" aria-hidden="true">{{ [...artist.name][0] }}</span>
        <span class="info"><strong>{{ artist.name }}</strong><small>{{ artist.albumCount }} 张专辑</small></span>
        <ChevronRight/>
      </button>
    </div>
  </template>
  <div v-if="!error && !page.playlists.length && !page.folder?.children.length && !page.songs.length && !page.albums.length && !page.artists.length" class="catalog-empty">
    <p v-if="loading" role="status">正在加载…</p>
    <p v-else-if="page.query">没有找到相关结果，试试其他分类。</p>
    <template v-else-if="list==='song' && !page.album && !page.playlist">
      <p>还没有歌曲。首次扫描可能需要一点时间，请稍后刷新曲库。</p>
      <button @click="$emit('refresh')"><RefreshCw/>刷新曲库</button>
    </template>
    <p v-else-if="page.playlist">这个歌单暂时没有歌曲。</p>
    <p v-else-if="list==='playlist'">暂无歌单。点击「新建歌单」，或从歌曲旁添加。</p>
    <p v-else-if="list==='folder'">还没有扫描到歌曲。</p>
    <p v-else>当前分类暂无内容。</p>
  </div>
  <button v-if="list!=='song' && page.more && !error" class="more" :disabled="loading" @click="$emit('more')">{{ loading ? '加载中…' : '加载更多' }}</button>
</template>

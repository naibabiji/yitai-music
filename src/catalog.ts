import { computed, nextTick, ref, shallowRef } from 'vue'
import { pageSize, type Album, type Artist, type Category, type Playlist, type Song, type connect } from './api.js'

type Session = ReturnType<typeof connect>
type Selection = { category: Category, query: string, artist?: Artist, album?: Album, playlist?: Playlist }
export interface Page extends Selection {
  folder?: ReturnType<typeof folderView>
  songs: Song[]
  albums: Album[]
  playlists: Playlist[]
  artists: Artist[]
  more: boolean
}

function emptyPage(selection: Selection): Page {
  return { ...selection, songs: [], albums: [], playlists: [], artists: [], more: false }
}

function trackOrder(a: Song, b: Song) {
  return (a.discNumber || 1) - (b.discNumber || 1) ||
    (a.track || 0) - (b.track || 0) || a.title.localeCompare(b.title)
}

const compare = new Intl.Collator('zh-CN',{numeric:true}).compare
export function folderView(index: Song[], path = '', recursive = false, query = '') {
  const prefix = path ? path+'/' : ''
  const counts = new Map<string, number>()
  const songs: Song[] = []
  const needle = query.toLowerCase()
  for (const song of index) {
    if (!song.path?.startsWith(prefix)) continue
    const name = song.path.slice(prefix.length)
    const slash = name.indexOf('/')
    if (needle && ![name,song.title,song.artist].some(v=>v.toLowerCase().includes(needle))) continue
    if (slash>=0) {
      const child = name.slice(0,slash)
      counts.set(child,(counts.get(child)??0)+1)
    }
    if (slash<0 || recursive || needle) songs.push(song)
  }
  const children = [...counts].sort(([a],[b])=>compare(a,b))
  return {index,path,prefix,recursive,children,songs}
}

async function fetchPage(client: Session, selection: Selection, previous?: Page) {
  const page = emptyPage(selection)
  const { album, artist, playlist, query, category } = selection
  if (playlist) {
    page.songs = await client.playlistTracks(playlist.id)
  } else if (category === 'playlist') {
    page.playlists = await client.playlists(query)
  } else if (album) {
    page.songs = (await client.tracks(album.id)).slice().sort(trackOrder)
  } else if (artist) {
    page.albums = await client.artistAlbums(artist.id)
  } else if (category === 'album') {
    const items = await client.albums(query, previous?.albums.length ?? 0)
    page.albums = (previous?.albums ?? []).concat(items)
    page.more = items.length === pageSize
  } else if (category === 'artist') {
    const items = await client.artists(query, previous?.artists.length ?? 0)
    page.artists = (previous?.artists ?? []).concat(items)
    page.more = !!query && items.length === pageSize
  } else {
    const items = await client.songs(query, previous?.songs.length ?? 0)
    if (!query && items.length >= 100) {
      // Use a single compact, permission-filtered index for the whole queue.
      page.songs = (await client.songIndex()).slice()
    } else {
      page.songs = (previous?.songs ?? []).concat(items)
    }
    page.more = !!query && items.length === 100
    if (!query) {
      page.songs.sort((a, b) => (a.album || '').localeCompare(b.album || '') || trackOrder(a, b))
    }
  }
  return page
}

export function useCatalog(session: () => Session) {
  const page = shallowRef(emptyPage({ category: 'song', query: '' }))
  const loading = ref(false)
  const error = ref('')
  const parents: { page: Page, top: number }[] = []
  let request = 0
  const list = computed(() => page.value.album || page.value.playlist ? 'song' : page.value.artist ? 'album' : page.value.category)

  async function open(selection: Selection, action: 'root' | 'detail' | 'append' = 'root') {
    const ticket = ++request
    const previous = page.value
    const top = window.scrollY
    loading.value = true
    error.value = ''
    if (action === 'root') parents.length = 0
    if (action === 'detail') parents.push({ page: previous, top })
    if (action !== 'append') {
      page.value = emptyPage(selection)
      window.scrollTo(0, 0)
    }
    try {
      if (selection.category==='folder') {
        const index = new Map<string,Song>()
        for (let offset=0; ;offset+=200) {
          const batch = await session().folderPage(offset)
          if (ticket!==request) return
          const previousSize=index.size
          for (const song of batch.songs) index.set(song.id,song)
          if (!batch.more) break
          if (batch.songs.length && previousSize===index.size) throw new Error('分页没有更新，请刷新曲库')
        }
        const folder = folderView([...index.values()].sort((a,b)=>compare(a.path!,b.path!)),'',false,selection.query)
        page.value={...emptyPage(selection),folder,songs:folder.songs}
        return
      }
      const result = await fetchPage(session(), selection, action === 'append' ? previous : undefined)
      if (ticket === request) page.value = result
    } catch (e) {
      if (ticket === request) error.value = e instanceof Error && (e.message==='曲库访问已失效，请退出后重新登录。' || (selection.category==='folder' && /[一-龥]/.test(e.message))) ? e.message : '加载失败，请检查网络后重试。'
    } finally {
      if (ticket === request) loading.value = false
    }
  }

  function root(category: Category, query: string) {
    return open({ category, query: query.trim() })
  }

  function detail(item: { artist: Artist } | { album: Album } | { playlist: Playlist }) {
    const { category, query, artist } = page.value
    return open({ category, query, artist, ...item }, 'detail')
  }

  async function back() {
    const parent = parents.pop()
    if (!parent) return
    request++
    loading.value = false
    error.value = ''
    page.value = parent.page
    await nextTick()
    window.scrollTo(0, parent.top)
  }
  function folderAt(path:string, recursive=false) {
    const current = page.value.folder
    if (!current) return
    const folder = folderView(current.index,path,recursive)
    page.value={...page.value,query:'',folder,songs:folder.songs}
    if (current.path!==path) window.scrollTo(0,0)
  }
  return { folderAt, page, list, loading, error, root, detail, back, loadMore: () => open(page.value, 'append') }
}

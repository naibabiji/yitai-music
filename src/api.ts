import { asset } from './mediaClient.js'
import type { Lyrics } from './lyrics.js'


export interface Song {
  path?: string
  id: string
  title: string
  artist: string
  album: string
  coverArt?: string
  track?: number
  discNumber?: number
  duration: number
}

export interface Album {
  id: string
  name: string
  artist: string
  coverArt?: string
  songCount: number
  year?: number
}

export interface Artist {
  id: string
  name: string
  albumCount: number
}

export interface Playlist {
  owner?: string
  readonly?: boolean
  smart?: boolean
  id: string
  name: string
  songCount: number
  coverArt?: string
}

export type Category = 'song' | 'album' | 'artist' | 'playlist' | 'folder'
export const pageSize = 48

export interface Permissions {
  restricted:boolean
  folders:string[]
  online:boolean
  shared:boolean
  import:boolean
  password:boolean
  favorites:boolean
  playlists:boolean
}

export interface Account {
  permissions?:Permissions
  scope:string
  id:string
  username:string
  admin:boolean
  remember:boolean
  adminURL?:string
  online?:boolean
}
export const headers: Record<string,string> = { 'X-Yitai':'1' }
export function bindAccount(user:Account) {
  headers['X-Yitai-Account']=user.scope
}
export function checkSession(status:number) {
  if (status===401) window.dispatchEvent(new Event('sessionexpired'))
}
export async function api<T = boolean>(action:string, input?:unknown, cancel?:AbortSignal):Promise<T> {
  const timeout=AbortSignal.timeout(action==='saveMusic'?60000:30000)
  const res = action==='versions' && input && typeof input==='object' && 'id' in input
    ? await asset('/api/versions',headers,JSON.stringify(input),AbortSignal.timeout(30000))
    : await fetch('/api/'+action, {
    method:'POST', signal:cancel ? AbortSignal.any([cancel,timeout]) : timeout,
    ...(input instanceof FormData ? { headers, body:input } : {
      headers:{...headers,'Content-Type':'application/json'}, body:JSON.stringify(input ?? {})
    })
  })
  if (!['session','login'].includes(action)) checkSession(res.status)
  const body = await res.json()
  if (!res.ok) throw new Error(body.error ?? '请求失败')
  return body
}

export function connect(cacheAssets=true) {
  async function request(method: string, options: Record<string, string|string[]> = {}) {
    const body = new URLSearchParams()
    for (const [key, value] of Object.entries(options)) for (const item of [value].flat()) body.append(key,item)
    const response = cacheAssets && method==='getLyricsBySongId' ? await asset('/rest/'+method,headers,body,AbortSignal.timeout(15000)) : await fetch('/rest/' + method, {
      method: 'POST', headers, body, signal: AbortSignal.timeout(15000)
    })
    checkSession(response.status)
    if (!response.ok) throw new Error()
    const data = (await response.json())['subsonic-response']
    if (data.error?.code===40) window.dispatchEvent(new Event('sessionexpired'))
    if (data.status !== 'ok') throw new Error(String(data.error?.code))
    return data
  }

  async function search(category: Exclude<Category, 'playlist'|'folder'>, query: string, offset: number) {
    const options = {
      query, albumCount: '0', artistCount: '0', songCount: '0',
      [category + 'Count']: String(category === 'song' ? 100 : pageSize),
      [category + 'Offset']: String(offset)
    }
    return (await request('search3', options)).searchResult3?.[category] ?? []
  }

  return {
    async song(id:string):Promise<Song> { return (await request('getSong',{id})).song },
    async songs(query: string, offset: number): Promise<Song[]> {
      return search('song', query, offset)
    },
    async albums(query: string, offset: number): Promise<Album[]> {
      if (query) return search('album', query, offset)
      const result = await request('getAlbumList2', {
        type: 'alphabeticalByName', size: String(pageSize), offset: String(offset)
      })
      return result.albumList2?.album ?? []
    },
    async artists(query: string, offset: number): Promise<Artist[]> {
      if (query) return search('artist', query, offset)
      const groups = (await request('getArtists')).artists?.index ?? []
      return groups.flatMap((group: { artist?: Artist[] }) => group.artist ?? [])
    },
    async artistAlbums(id: string): Promise<Album[]> {
      return (await request('getArtist', { id })).artist?.album ?? []
    },
    async tracks(id: string): Promise<Song[]> {
      return (await request('getAlbum', { id })).album?.song ?? []
    },
    folderPage(offset:number) {
      return api<{songs:Song[],more:boolean}>('browseFolders',{offset})
    },
    createPlaylist(name:string, songId:string[]) {
      return request('createPlaylist',{name,songId})
    },
    addSongs(playlistId:string,songIdToAdd:string[]) {
      return request('updatePlaylist',{playlistId,songIdToAdd})
    },
    renamePlaylist(playlistId:string,name:string) {
      return request('updatePlaylist',{playlistId,name})
    },
    deletePlaylist(id:string) {
      return request('deletePlaylist',{id})
    },
    async replaceTracks(playlist:Playlist, before:Song[], songs:Song[]) {
      const latest = (await request('getPlaylist',{id:playlist.id})).playlist
      if (latest.songCount!==before.length || (latest.entry?.length ?? 0)!==before.length ||
          before.some((song,i)=>song.id!==latest.entry[i].id)) throw new Error('changed')
      if (!songs.length) {
        return request('updatePlaylist',{playlistId:playlist.id,songIndexToRemove:before.map((_,i)=>String(i))})
      }
      return request('createPlaylist',{playlistId:playlist.id,songId:songs.map(s=>s.id)})
    },
    async playlists(query: string): Promise<Playlist[]> {
      const result: Playlist[] = (await request('getPlaylists')).playlists?.playlist ?? []
      const needle = query.toLocaleLowerCase()
      return result.filter(list => list.name.toLocaleLowerCase().includes(needle))
    },
    async playlistTracks(id: string): Promise<Song[]> {
      return (await request('getPlaylist', { id })).playlist?.entry ?? []
    },
    async lyrics(id: string): Promise<Lyrics[]> {
      const result = await request('getLyricsBySongId', { id })
      return result.lyricsList?.structuredLyrics ?? []
    },
    async favorites(): Promise<Song[]> {
      const result = await request("getStarred2")
      return result.starred2?.song ?? []
    },
    async setFavorite(id: string, liked: boolean) {
      await request(liked ? "star" : "unstar", { id })
    },
    async cover(id: string, signal: AbortSignal, size = 600) {
      const body = new URLSearchParams()
      body.set("id", id)
      body.set('size', String(size))
      const response = cacheAssets ? await asset('/rest/getCoverArt',headers,body,signal)
        : await fetch('/rest/getCoverArt',{method:'POST',headers,body,signal})
      checkSession(response.status)
      if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) throw new Error()
      return response.blob()
    },
    stream(id: string, cache=true) {
      const p = new URLSearchParams()
      p.set('id', id)
      p.set('scope',headers['X-Yitai-Account'])
      p.set('play',crypto.randomUUID())
      if(cache)p.set('cache','1')
      return '/rest/stream?' + p
    }
  }
}

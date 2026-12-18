// A catalog result has to retain the platform's identifiers. A Navidrome
// song ID or a title match alone cannot identify the online recording.
export const platforms = { kw:'酷我', kg:'酷狗', tx:'QQ 音乐', wy:'网易云', mg:'咪咕' }
export const qualities = ['128k','320k','flac','flac24bit'] as const
export type Platform = keyof typeof platforms
export type Quality = typeof qualities[number]
export type Capabilities = Partial<Record<Platform,Quality[]>>
type Id = number | string
type AudioType = {type:Quality, hash?:string, size?:string}

export type CatalogSong = {
  name:string
  singer:string
  albumName?:string
  albumId?:Id
  interval?:string
  types?:AudioType[]
} & (
  | {source:'kw', musicRid:Id}
  | {source:'wy', id:Id}
  | {source:'kg', audioId:Id, types:AudioType[], albumAudioId?:Id}
  | {source:'tx', mid:string, songId?:Id, strMediaMid?:string, albumMid?:string}
  | {source:'mg', songId:Id, copyrightId:string}
)

export function availableQualities(song:CatalogSong, capabilities:Capabilities) {
  const supported = capabilities[song.source] ?? []
  return supported.filter(q => {
    if (song.source === 'kg') return song.types.some(t => t.type === q && t.hash?.trim())
    return !song.types || song.types.some(t => t.type === q)
  })
}

function identifier(value:Id) {
  if (typeof value === 'string' ? value.trim() : Number.isSafeInteger(value)) return value
  throw Error('搜索结果缺少有效的歌曲标识')
}

export function catalogTrack(song:CatalogSong, quality:Quality, capabilities:Capabilities) {
  if (!availableQualities(song,capabilities).includes(quality)) throw Error('歌曲和音源不支持所选音质')
  const {source,name,singer,albumName,albumId,interval,types=[]} = song
  const musicInfo = {
    source,name,singer,albumName,albumId,interval,types,
    _types:Object.fromEntries(types.map(entry => [entry.type,entry]))
  }
  function fields() {
    switch (song.source) {
      case 'kw': return {songmid:identifier(String(identifier(song.musicRid)).replace(/^MUSIC_/,''))}
      case 'wy': return {songmid:identifier(song.id)}
      case 'kg': return {songmid:identifier(song.audioId),hash:musicInfo._types[quality].hash,albumAudioId:song.albumAudioId}
      case 'tx': return {songmid:identifier(song.mid),songId:song.songId,strMediaMid:song.strMediaMid,albumMid:song.albumMid}
      case 'mg': return {songmid:identifier(song.songId),copyrightId:identifier(song.copyrightId)}
    }
  }
  return {source,quality,musicInfo:{...musicInfo,...fields()}}
}

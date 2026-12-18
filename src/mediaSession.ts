import { watchEffect, type Ref } from 'vue'
import type { Song } from './api'

type Controls = {
  current: Readonly<Ref<Song | undefined>>
  playing: Ref<boolean>
  audio: Ref<HTMLAudioElement | undefined>
  play: () => void
  canSkip: (action: 'previous' | 'next') => boolean
  skip: (action: 'previous' | 'next') => void
}

export function useMediaSession(controls: Controls) {
  if (!navigator.mediaSession) return
  const session = navigator.mediaSession

  watchEffect(() => {
    const song = controls.current.value
    if ('MediaMetadata' in window) {
      session.metadata = song ? new MediaMetadata({
        title: song.title, artist: song.artist, album: song.album,
        artwork: [{ src: '/icon-512.png?v=2', sizes: '512x512', type: 'image/png' }]
      }) : null
    }
  })
  watchEffect(() => {
    session.playbackState = !controls.current.value ? 'none' :
      controls.playing.value ? 'playing' : 'paused'
  })

  function bind(action: MediaSessionAction, handler: MediaSessionActionHandler | null) {
    try {
      session.setActionHandler(action, handler)
    } catch {
      // Browsers can implement individual actions independently.
    }
  }
  watchEffect(cleanup => {
    if (!controls.current.value) return
    bind('play', controls.play)
    bind('pause', () => controls.audio.value?.pause())
    bind('previoustrack', controls.canSkip('previous') ? () => controls.skip('previous') : null)
    bind('nexttrack', controls.canSkip('next') ? () => controls.skip('next') : null)
    bind('seekto', ({seekTime}) => {
      const audio = controls.audio.value
      if (audio && seekTime !== undefined && Number.isFinite(audio.duration)) {
        audio.currentTime = Math.max(0, Math.min(audio.duration, seekTime))
      }
    })
    cleanup(() => {
      for (const action of ['play','pause','previoustrack','nexttrack','seekto'] as const) bind(action, null)
    })
  })
}

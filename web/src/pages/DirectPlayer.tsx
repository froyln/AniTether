import { browserStorage } from '../browserStorage'
import { useCallback, useEffect, useRef, useState } from 'react'
import { request } from '../api'
import { useAuth } from '../AuthContext'

type State = { anime: number; episode: number; seconds: number; playing: boolean }

export function DirectPlayer({ anime, episode, url, source, onWatched, onFailure }: {
  anime: number; episode: number; url: string; source: string; onWatched: () => void; onFailure: () => void
}) {
  const { user } = useAuth()
  const video = useRef<HTMLVideoElement>(null)
  const key = ['position', user!.id, anime, episode].join(':')
  const [host, setHost] = useState('')
  const [message, setMessage] = useState('')
  const guest = location.hash.match(/^#room=([a-f0-9-]{36})$/i)?.[1]
  const room = host || guest
  const completed = useRef(false)
  const invite = new URL(location.href)
  invite.searchParams.set('source', source)
  invite.hash = 'room=' + host
  const state = useCallback(() => ({ anime, episode, seconds: video.current!.currentTime, playing: !video.current!.paused }), [anime, episode])
  const create = async () => {
    try {
      const result = await request<{id:string}>('/rooms', { method:'POST', body: JSON.stringify(state()) })
      setHost(result.id)
    } catch { setMessage('Could not start room.') }
  }
  useEffect(() => {
    if (!room) return
    let busy = false
    let closed = false
    const sync = async () => {
      const player = video.current
      if (!player || busy || closed || !player.readyState) return
      busy = true
      try {
        if (host) {
          await request('/rooms/' + room, { method:'PUT', body: JSON.stringify(state()) })
        } else {
          const latest = await request<State>('/rooms/' + room)
          if (closed) return
          if (latest.anime !== anime || latest.episode !== episode) throw new Error()
          if (Math.abs(player.currentTime - latest.seconds) > 2) player.currentTime = latest.seconds
          if (!latest.playing) player.pause()
          else if (player.paused) await player.play().catch(() => setMessage('Press play to join.'))
        }
      } catch { setMessage('Room unavailable. Rejoin or start a new room.') }
      finally { busy = false }
    }
    const timer = setInterval(sync, 2000)
    return () => { closed = true; clearInterval(timer) }
  }, [room, host, anime, episode, state])

  useEffect(() => {
    if (guest) return
    const player = video.current!
    const save = () => {
      if (player.currentTime > 0 && !player.ended) browserStorage.setItem(key, String(player.currentTime))
    }
    const timer = setInterval(save, 5000)
    window.addEventListener('pagehide', save)
    return () => { save(); clearInterval(timer); window.removeEventListener('pagehide', save) }
  }, [key, guest])

  return <>
    <video className="watch-iframe" ref={video} controls playsInline src={url} onError={onFailure}
      onLoadedMetadata={e => {
        const position = Number(browserStorage.getItem(key))
        if (!guest && position > 0 && position < e.currentTarget.duration) e.currentTarget.currentTime = position
      }}
      onEnded={e => {
        if (!guest) browserStorage.removeItem(key)
        const { duration, played } = e.currentTarget
        let watched = 0
        for (let i = 0; i < played.length; i++) watched += played.end(i) - played.start(i)
        if (!completed.current && watched >= duration * 0.9) {
          completed.current = true
          onWatched()
        }
      }} />
    {!room && <button onClick={create}>Watch together</button>}
    {host && <label>Private invite <input readOnly onFocus={e => e.target.select()} value={invite.href} /></label>}
    {guest && <span>Following host · </span>}
    {room && <button onClick={() => { location.hash = ''; location.reload() }}>Leave room</button>}
    <span role="status">{message}</span>
  </>
}

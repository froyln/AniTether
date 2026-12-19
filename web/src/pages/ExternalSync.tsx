import { useRef, useState } from 'react'
import { api, request, type ListEntry } from '../api'

type Remote = Pick<ListEntry, 'progress' | 'status' | 'score'>

export function ExternalSync({ entry, onChange }: { entry: ListEntry; onChange: (entry: ListEntry) => void }) {
  const [provider, setProvider] = useState('anilist')
  const [token, setToken] = useState('')
  const [remote, setRemote] = useState<Remote>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const preview = useRef<AbortController | null>(null)
  const transfer = async (action: 'read' | 'push' | 'pull') => {
    if (action !== 'read' && !confirm('Replace ' + (action === 'push' ? provider : 'local') + ' status, progress and score for this title?')) return
    const controller = action === 'read' ? new AbortController() : null
    preview.current = controller
    setRemote(undefined)
    setBusy(true)
    setMessage('')
    try {
      if (action === 'pull' && remote) {
        onChange(await api.updateEntry(entry.anilistId, { ...remote, score: remote.score ?? 0 }))
      } else {
        const result = await request<Remote>('/external/' + provider + '/' + entry.anilistId, {
          signal: controller?.signal, method:'POST', body: JSON.stringify({ token, push: action === 'push' })
        })
        if (controller) {
          if (!controller.signal.aborted) setRemote(result)
          return
        }
      }
      setMessage('Updated.')
      setRemote(undefined)
      setToken('')
    } catch (e) {
      if (!controller?.signal.aborted) setMessage(e instanceof Error ? e.message : 'Sync failed.')
    } finally {
      preview.current = null
      setBusy(false)
    }
  }
  return <details className="card" onToggle={e => {
    if (!e.currentTarget.open) { preview.current?.abort(); setToken(''); setRemote(undefined) }
  }}>
    <summary>Sync this title</summary>
    <p>Use your own OAuth access token. This server forwards it to the selected service without saving it.</p>
    <select disabled={busy} aria-label="Sync service" value={provider} onChange={e => {
      setProvider(e.target.value); setRemote(undefined); setToken(''); setMessage('')
    }}>
      <option value="anilist">AniList</option><option value="mal" disabled={!entry.malId}>MyAnimeList</option>
    </select>
    <input aria-label="Access token" placeholder="Access token" disabled={busy} type="password" autoComplete="off" value={token}
      onChange={e => { setToken(e.target.value); setRemote(undefined) }} />
    <p>Local · {entry.status} · {entry.progress} episodes · {entry.score ?? 0}/10</p>
    <button disabled={busy || !token} onClick={() => transfer('read')}>Check remote</button>
    <button disabled={busy || !token} onClick={() => transfer('push')}>Send local to service</button>
    {remote && <p>Remote · {remote.status} · {remote.progress} episodes · {remote.score}/10
      <button disabled={busy} onClick={() => transfer('pull')}>Apply remote locally</button></p>}
    <span role="status">{message}</span>
  </details>
}

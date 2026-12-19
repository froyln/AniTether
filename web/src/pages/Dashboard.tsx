import { browserStorage } from '../browserStorage'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { request, type ListEntry } from '../api'
import { useAuth } from '../AuthContext'
import { download } from '../exportList'

type Release = { mediaId: number; episode: number; airingAt: number }
type History = { id: number; progress: number; createdAt: string }

function useData<T>(path: string, version = 0) {
  const [data, setData] = useState<T>()
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = true
    request<T>(path).then(value => { if (active) { setData(value); setFailed(false) } }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [path, attempt, version])
  return { data, error: failed && <button onClick={() => retry(attempt + 1)}>Retry</button> }
}

export function Dashboard({ list }: { list: ListEntry[] }) {
  const { user } = useAuth()
  const [now, setNow] = useState(Date.now)
  const calendar = useData<Release[]>('/calendar', Math.floor(now / 1800000) + list.length)
  const history = useData<History[]>('/history', list.reduce((sum,e) => sum + e.progress, 0))
  const titles = new Map(list.map(e => [e.anilistId, e.titleEnglish ?? e.titleRomaji]))
  const alerts = 'alerts:' + user!.id
  const [enabled, setEnabled] = useState(() => !!browserStorage.getItem(alerts))
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const syncAlerts = (event: StorageEvent) => {
      if (event.key === alerts || event.key === null) setEnabled(!!browserStorage.getItem(alerts))
    }
    window.addEventListener('storage', syncAlerts)
    return () => window.removeEventListener('storage', syncAlerts)
  }, [alerts])
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!enabled || !calendar.data || !('Notification' in window) || Notification.permission !== 'granted') return
    const since = Number(browserStorage.getItem(alerts))
    // A different tab can disable notifications before its storage event arrives.
    if (!Number.isFinite(since) || since <= 0) return
    for (const r of calendar.data) {
      if (r.airingAt * 1000 <= since || r.airingAt * 1000 > now) continue
      const title = list.find(e => e.anilistId === r.mediaId && e.progress < r.episode)
      if (!title) continue
      const message = (title.titleEnglish ?? title.titleRomaji) + ' · Episode ' + r.episode
      const options = { tag: r.mediaId + '-' + r.episode }
      if (navigator.serviceWorker?.controller) {
        navigator.serviceWorker.ready.then(reg => reg.showNotification(message, options)).catch(() => setNotice('Notifications unavailable.'))
      } else {
        Promise.resolve().then(() => new Notification(message, options)).catch(() => setNotice('Notifications unavailable.'))
      }
    }
    browserStorage.setItem(alerts, String(Math.max(now, since)))
  }, [enabled, calendar.data, list, now, alerts])

  const toggle = async () => {
    if (enabled) browserStorage.removeItem(alerts)
    else if (await Notification.requestPermission() === 'granted') browserStorage.setItem(alerts, String(Date.now()))
    else return setNotice('Allow notifications in browser settings.')
    setNotice('')
    setEnabled(!enabled)
  }
  const week = calendar.data?.filter(r => r.airingAt * 1000 > now && r.airingAt * 1000 <= now + 604800000)
  return <section className="home-row">
    {!list.length && <div className="card"><h2>Build your watchlist</h2>
      <p><Link to="/settings#import">Import your list</Link> or <Link to="/catalog">browse the catalog</Link>. Rate a show 7 or higher for recommendations.</p>
      <Link to="/settings">Choose language and audio</Link>
      {user?.isAdmin && <p><Link to="/admin/sources">Configure your first playback source</Link></p>}</div>}
    <details className="card" open={list.length > 0}>
      <summary>Next seven days · {week?.length ?? '…'} releases</summary>
      {calendar.error}
      {week?.length === 0 && <p className="muted">No scheduled episodes on your list this week.</p>}
      {week?.map(r => <p key={r.mediaId + '-' + r.episode}>
        <time>{new Date(r.airingAt * 1000).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</time>
        {' · '}<Link to={'/anime/' + r.mediaId}>{titles.get(r.mediaId)} · Ep {r.episode}</Link></p>)}
      {'Notification' in window && <button onClick={toggle}>{enabled ? 'Disable' : 'Enable'} alerts while Home is open</button>}
      <span role="status">{notice}</span>
    </details>
    <details className="card">
      <summary>{list.filter(e => e.status === 'Completed').length} completed · {list.reduce((sum,e) => sum + e.progress, 0)} episodes · History and exports</summary>
      <p>Recent progress, including imports</p>{history.error}
      {history.data?.filter(h => titles.has(h.id)).map(h => <p key={h.id + h.createdAt}>
        {new Date(h.createdAt).toLocaleDateString()} · <Link to={'/anime/' + h.id}>{titles.get(h.id)} · Ep {h.progress}</Link></p>)}
      {(['json','csv','xml'] as const).map(f => <button key={f} disabled={!list.length} onClick={() => download(list, f)}>Download {f === 'xml' ? 'MAL XML' : f.toUpperCase()}</button>)}
      <p className="muted">MAL XML skips {list.filter(e => !e.malId).length} titles without a MAL ID.</p>
    </details>
  </section>
}

export function Relations({ id }: { id: number }) {
  const { data, error } = useData<{id:number; title:string; kind:string; format:string}[]>('/anime/' + id + '/relations')
  if (!data?.length && !error) return null
  return <details className="card" open={data?.[0]?.kind === 'SEQUEL'}>
    <summary>Related anime</summary>{error}
    {data?.map(r => <p key={r.id}><Link to={'/anime/' + r.id}>{r.title}</Link> · {r.kind.replaceAll('_',' ').toLowerCase()} · {r.format}</p>)}
  </details>
}

export function Overview() {
  const { data, error } = useData<{ users:number; active:number; databaseBytes:number; sources:number }>('/admin/overview')
  return <section className="card">{error}{data && <>
    API connected · PostgreSQL {(data.databaseBytes / 1048576).toFixed(1)} MiB · {data.users} users · {data.active} with changes this week · {data.sources} sources
  </>}</section>
}

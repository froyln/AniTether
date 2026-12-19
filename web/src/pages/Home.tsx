import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, type Anime, type ListEntry, type Source } from '../api'
import { SEASONS, seasonAt } from '../catalogFilters'
import { AnimeCard } from './AnimeCard'
import { EntryCard } from './EntryCard'
import { Dashboard } from './Dashboard'
import './Home.css'

const now = seasonAt(new Date())

const ROWS: { title: string; filters: Record<string, string> }[] = [
  { title: 'Trending now', filters: { sort: 'trending' } },
  { title: `Popular this season · ${SEASONS[now.season]} ${now.year}`, filters: { season: now.season, year: String(now.year), sort: 'popular' } },
  { title: 'All-time top rated', filters: { sort: 'score' } },
]

export function Home() {
  const navigate = useNavigate()
  const [list, setList] = useState<ListEntry[] | null>(null)
  const [sources, setSources] = useState<Source[]>([])
  const [sourceError, setSourceError] = useState(false)

  const [listError, setListError] = useState(false)
  const loadList = () => {
    api.getList().then(value => { setList(value); setListError(false) }).catch(() => setListError(true))
  }

  const loadSources = () => api.getWatchSources().then(value => { setSources(value); setSourceError(false) }).catch(() => setSourceError(true))

  useEffect(() => {
    loadList()
    void loadSources()
  }, [])

  const update = async (anilistId: number, patch: Parameters<typeof api.updateEntry>[1]) => {
    try {
      const updated = await api.updateEntry(anilistId, patch)
      setList(current => current?.map(e => e.anilistId === anilistId ? updated : e) ?? null)
    } catch {
      setListError(true)
    }
  }

  const add = async (anilistId: number) => {
    try {
      const added = await api.addToList(anilistId)
      setList(current => [...(current ?? []).filter(e => e.anilistId !== anilistId), added])
    } catch {
      setListError(true)
    }
  }

  const watching = (list ?? [])
    .filter((e) => e.status === 'Watching' || e.status === 'Rewatching')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const inList = new Set((list ?? []).map((e) => e.anilistId))

  return (
    <div className="home">
      {listError && <p role="alert">Could not refresh your list. <button onClick={loadList}>Retry</button></p>}
      {sourceError && <p role="alert">Could not load watch sources. <button onClick={loadSources}>Retry</button></p>}
      {watching.length > 0 && (
        <Row title="Continue watching" seeAll="/list?status=Watching">
          {watching.map((entry) => (
            <EntryCard
              key={entry.anilistId}
              entry={entry}
              sources={sources}
              update={update}
              onOpen={() => navigate(`/anime/${entry.anilistId}`)}
            />
          ))}
        </Row>
      )}
      {list && <Dashboard list={list} />}
      {list?.some(e => (e.score ?? 0) >= 7 && ['Watching','Completed','Rewatching'].includes(e.status)) &&
        <Recommendations inList={inList} onAdd={add} />}
      {ROWS.map((row) => (
        <CatalogRow key={row.title} title={row.title} filters={row.filters} inList={inList} onAdd={add} />
      ))}
    </div>
  )
}

function CatalogRow({
  title,
  filters,
  inList,
  onAdd,
}: {
  title: string
  filters: Record<string, string>
  inList: Set<number>
  onAdd: (anilistId: number) => void
}) {
  const [anime, setAnime] = useState<Anime[] | null>(null)
  const [error, setError] = useState(false)

  const load = () => {
    api.browseCatalog(filters, 1).then(value => { setAnime(value); setError(false) }).catch(() => setError(true))
  }
  useEffect(load, [filters])

  return (
    <Row title={title} seeAll={`/catalog?${new URLSearchParams(filters)}`}>
      {error && <p className="muted">Couldn't load this row. <button onClick={load}>Retry</button></p>}
      {!anime && !error && Array.from({ length: 8 }, (_, i) => <div key={i} className="cover skeleton" />)}
      {anime?.map((a) => <AnimeCard key={a.anilistId} anime={a} inList={inList.has(a.anilistId)} onAdd={onAdd} />)}
    </Row>
  )
}

function Row({ title, seeAll, children }: { title: string; seeAll?: string; children: ReactNode }) {
  return (
    <section className="home-row">
      <header>
        <h2>{title}</h2>
        {seeAll && <Link to={seeAll}>See all →</Link>}
      </header>
      <div className="row-scroller">{children}</div>
    </section>
  )
}

function Recommendations({ inList, onAdd }: { inList: Set<number>; onAdd: (id: number) => void }) {
  const root = useRef<HTMLDivElement>(null)
  const [items, setItems] = useState<Anime[] | null>(null)
  const [error, setError] = useState(false)
  const load = () => {
    api.recommendations().then(value => { setItems(value); setError(false) }).catch(() => setError(true))
  }
  useEffect(() => {
    if (!('IntersectionObserver' in window)) return load()
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect()
        load()
      }
    })
    observer.observe(root.current!)
    return () => observer.disconnect()
  }, [])
  const fresh = items?.filter(a => !inList.has(a.anilistId))
  if (fresh?.length === 0) return null
  return <div ref={root}>
    <Row title="Recommended for you">
      {error && <button onClick={load}>Retry recommendations</button>}
      {!error && !items && <div className="cover skeleton" />}
      {fresh?.map(a => <AnimeCard key={a.anilistId} anime={a} inList={false} onAdd={onAdd} />)}
    </Row>
  </div>
}

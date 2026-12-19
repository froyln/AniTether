import { browserStorage } from '../browserStorage'
import { DirectPlayer } from './DirectPlayer'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, type AnimeDetail as AnimeDetailData, type ListEntry, type Source } from '../api'
import { lastAired } from '../airing'
import { useAuth } from '../AuthContext'
import { groupByLanguage, AUDIO_LABELS, LANGUAGE_LABELS, orderSources } from '../sourceLanguage'
import { canEmbed, canFrame, canSwitchAudio, linkFor, resolveEmbedUrl, resolveWatchUrl } from '../watchUrl'
import './AnimeWatch.css'

// "Played long enough, mark it watched automatically" fallback for players we can't
// read progress from directly.
// The old fallback now prompts for confirmation. Only direct video can report playback.
const AUTO_MARK_MS = 5 * 60 * 1000

export function AnimeWatch() {
  const { anilistId, episode: episodeParam } = useParams<{ anilistId: string; episode: string }>()
  const id = Number(anilistId)
  const episode = Number(episodeParam)
  const navigate = useNavigate()
  const { language, audio: defaultAudio, user, refresh } = useAuth()
  const audioKey = 'audio:' + user?.id + ':' + id
  const audio = browserStorage.getItem(audioKey) ?? defaultAudio
  // ?source=<id> (from a card's or dialog's ▶ on a specific site, or Prev/Next) opens the
  // player on that site, not this page's own default. Ignored when it can't be framed.
  const [params] = useSearchParams()

  const [detail, setDetail] = useState<AnimeDetailData | null>(null)
  const [sources, setSources] = useState<Source[]>([])
  // undefined = list still loading, null = not in the list
  const [entry, setEntry] = useState<ListEntry | null | undefined>(undefined)
  const [sourceId, setSourceId] = useState<string | null>(null)
  const [failed, setFailed] = useState<string[]>([])
  const [remind, setRemind] = useState(false)
  const [marked, setMarked] = useState(false)
  const [reported, setReported] = useState(false)
  const reportRequest = useRef<symbol | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadEntry = () => api.getEntry(id).then(setEntry)

  useEffect(() => {
    let stale = false
    setDetail(null)
    setEntry(undefined)
    setSourceId(null)
    setError(null)
    api
      .getAnimeDetail(id)
      .then((value) => { if (!stale) setDetail(value) })
      .catch(() => { if (!stale) setError('Could not load this anime.') })
    api.getWatchSources().then((value) => { if (!stale) setSources(value) })
      .catch(() => { if (!stale) setError('Could not load sources.') })
    api.getEntry(id).then((value) => { if (!stale) setEntry(value) })
      .catch(() => { if (!stale) setError('Could not load your list entry.') })
    return () => { stale = true }
  }, [id])

  useEffect(() => {
    setFailed([])
    setMarked(false)
  }, [id, episode])

  // Computed with detail possibly still null (loading) so every hook below stays above
  // the "still loading" early return — React requires the same hooks every render.
  const anime = detail?.anime
  const sourceLinks = detail?.sourceLinks ?? []
  const link = (source: Source) => linkFor(sourceLinks, source)
  // A source is frameable when it has an embed provider URL or, when opted in
  // via allowPageEmbed, its own episode page frames cleanly too (that page's
  // URL is the episode template itself, so canPageEmbed uses canWatch's rule).
  const embeddable = anime ? sources.filter((s) => canFrame(s, link(s), anime.malId)) : []
  const preference = 'source:' + user?.id + ':' + id
  const available = orderSources(embeddable, language, browserStorage.getItem(preference) ?? entry?.lastSourceId)
    .filter(s => !failed.includes(s.id)).sort((a,b) => Number(b.healthy) - Number(a.healthy))
  const defaultSource = available.find(s => s.healthy && s.id === browserStorage.getItem(preference)) ?? available[0]
  const requested = available.find((s) => s.id === (sourceId ?? params.get('source')))
  const activeSource = requested ?? defaultSource
  const frameUrl =
    activeSource && anime
      ? canEmbed(activeSource, link(activeSource), anime.malId)
        ? resolveEmbedUrl(activeSource, link(activeSource), id, anime.malId, episode, audio)
        : activeSource.allowPageEmbed
          ? resolveWatchUrl(activeSource, link(activeSource), id, anime.malId, anime.titleEnglish ?? anime.titleRomaji, episode, audio)
          : null
      : null

  const direct = !!frameUrl && /\.(mp4|webm|m4v)(?:[?#]|$)/i.test(frameUrl)
  useEffect(() => {
    setReported(false)
    setRemind(false)
    return () => { reportRequest.current = null }
  }, [activeSource?.id, frameUrl, id, episode])

  const fallback = () => {
    if (!activeSource) return
    const next = available.find(s => s.id !== activeSource.id)
    setFailed(current => [...current, activeSource.id])
    setSourceId(next?.id ?? null)
    setError(next ? 'Source unavailable. Trying ' + next.name : 'No more sources. Select a source below to retry.')
  }

  // Same rule as the anime page: nothing to play before an episode has aired anywhere.
  const airedThrough = lastAired(anime)
  const invalidEpisode = !Number.isSafeInteger(episode) || episode < 1 || episode > Math.min(10000, anime?.episodes ?? Infinity)
  const notAired = invalidEpisode || episode > airedThrough

  // Not in the list yet? Add it first, so the button always works.
  const markWatched = async () => {
    if (entry === undefined || marked || (entry && entry.progress >= episode)) return
    setMarked(true)
    try {
      const current = entry ?? await api.addToList(id)
      setEntry(await api.applyProgress(id, episode, activeSource?.id, current.revision))
    } catch {
      setMarked(false)
      setError('Could not update your list.')
      loadEntry().catch(() => setError('Could not reload your list entry.'))
    }
  }

  // Auto-mark after AUTO_MARK_MS on the page. Reschedules on a source switch too, so a
  // stale timer can't record lastSourceId for whatever source was active when it was
  // first set rather than the current one.
  useEffect(() => {
    // This timer only displays a reminder.
    if (direct || !frameUrl || !entry || marked || entry.progress >= episode || notAired) return
    const timer = setTimeout(() => setRemind(true), AUTO_MARK_MS)
    return () => clearTimeout(timer)
  }, [entry, marked, notAired, episode, activeSource?.id, direct, frameUrl])

  // The automatic health checks can't see a dead player (they only read status and
  // headers), so this is how a user tells the admins that one is broken.
  const reportBroken = async () => {
    if (!activeSource || !frameUrl || reported) return
    const request = Symbol()
    reportRequest.current = request
    setReported(true)
    try {
      await api.reportBroken(activeSource.id, { anilistId: id, episode, url: frameUrl })
      if (reportRequest.current === request && available.length > 1) fallback()
    } catch {
      if (reportRequest.current !== request) return
      setReported(false)
      setError('Could not send that report.')
    }
  }

  // Sub/Dub is the user's stored preference (context), so the next anime and the
  // "Open on site" link agree with the player. One PATCH that also preserves language.
  const switchAudio = async (value: string) => {
    if (value === audio || !user) return
    setError(null)
    try {
      await api.updatePreferences(user, { preferredAudio: value })
      browserStorage.setItem(audioKey, value)
      await refresh()
    } catch {
      setError('Could not save audio preference.')
    }
  }

  if (!detail || !anime) return <p className="muted">{error ?? 'Loading…'}</p>

  if (invalidEpisode) return <p role="alert">Invalid episode. <Link to={`/anime/${id}`}>Choose an episode</Link></p>

  const title = anime.titleEnglish ?? anime.titleRomaji
  const totalEpisodes = anime.episodes ?? Infinity
  // Carry the active source forward, else Prev/Next drops ?source= and the player silently
  // reverts to the default one — the same source the user picked on, or the per-source page.
  const goToEpisode = (ep: number) => navigate(`/anime/${id}/watch/${ep}${activeSource ? `?source=${activeSource.id}` : ''}`)

  return (
    <div className="anime-watch">
      <div className="watch-head">
        <Link to={`/anime/${id}`} className="muted">
          ← {title}
        </Link>
        <h1>
          {title} · Episode {episode}
        </h1>
      </div>

      {notAired && (
        <div className="card">
          <p className="muted">{airedThrough === 0 ? 'Coming soon — this anime hasn\'t aired yet.' : `Episode ${episode} hasn't aired yet.`}</p>
        </div>
      )}

      {!notAired && embeddable.length === 0 && (
        <div className="card">
          <p className="muted">No in-page source available for this anime yet.</p>
          <button type="button" className="link-button" onClick={() => navigate(`/anime/${id}`)}>
            Go to the anime page to watch on another site
          </button>
        </div>
      )}

      {!notAired && activeSource && frameUrl && (
        <div className="watch-player card">
          {direct ? <DirectPlayer key={id + ":" + episode + ":" + frameUrl} source={activeSource.id} anime={id} episode={episode} url={frameUrl}
            onWatched={() => { if (entry) void markWatched() }} onFailure={fallback} /> : <iframe onError={fallback}
            key={`${activeSource.id}-${episode}-${audio}`}
            src={frameUrl}
            className="watch-iframe"
            allowFullScreen
            referrerPolicy="no-referrer"
            sandbox={activeSource.sandboxed ? 'allow-scripts allow-same-origin allow-forms' : undefined}
            title={`${title} episode ${episode} on ${activeSource.name}`}
          />}
        </div>
      )}

      {remind && !direct && !marked && <p role="status">Finished this episode? Mark it watched below.</p>}
      <div className="watch-controls">
        <div className="watch-controls-group">
          <span className="stepper">
            <button type="button" disabled={episode <= 1} onClick={() => goToEpisode(episode - 1)}>
              ◀ Prev
            </button>
            <button type="button" disabled={episode >= Math.min(totalEpisodes, airedThrough)} onClick={() => goToEpisode(episode + 1)}>
              Next ▶
            </button>
          </span>
          {activeSource && canSwitchAudio(activeSource.embedUrlTemplate) && (
            <span className="stepper" role="group" aria-label="Audio form">
              {Object.keys(AUDIO_LABELS).map((form) => (
                <button key={form} type="button" className={audio === form ? 'primary' : ''} onClick={() => switchAudio(form)}>
                  {AUDIO_LABELS[form]}
                </button>
              ))}
            </span>
          )}
          {!notAired && (
            <button type="button" className="primary" disabled={entry === undefined || marked || (!!entry && entry.progress >= episode)} onClick={markWatched}>
              {marked || (entry && entry.progress >= episode) ? 'Watched ✓' : '✓ Mark as watched'}
            </button>
          )}
        </div>
        <div className="watch-controls-group">
          {activeSource && (
            <button
              type="button"
              className="link-button"
              onClick={() => window.open(resolveWatchUrl(activeSource, link(activeSource), id, anime.malId, title, episode, audio), '_blank', 'noopener,noreferrer')}
            >
              Open on site ↗
            </button>
          )}
          {!notAired && activeSource && frameUrl && (
            <button type="button" className="link-button report" onClick={reportBroken} disabled={reported}>
              {reported ? 'Reported ✓' : '⚠ Report problem'}
            </button>
          )}
        </div>
      </div>

      {(embeddable.length > 1 || failed.length > 0) &&
        groupByLanguage(embeddable, language).map(({ language: lang, items }, i) => (
          <details key={lang} className="source-language-group" open={i === 0}>
            <summary>{i === 0 ? 'Source' : `${LANGUAGE_LABELS[lang] ?? lang} sites (${items.length})`}</summary>
            <div className="source-buttons">
              {items.map((source) => (
                <button
                  key={source.id}
                  type="button"
                  className={source.id === activeSource?.id ? 'primary' : ''}
                  onClick={() => {
                    setFailed([])
                    setReported(false)
                    setError(null)
                    browserStorage.setItem(preference, source.id)
                    setSourceId(source.id)
                  }}
                >
                  {source.name}
                </button>
              ))}
            </div>
          </details>
        ))}

      {error && <p role="alert">{error}</p>}
    </div>
  )
}

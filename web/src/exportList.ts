import type { ListEntry } from './api'

function csv(value: unknown) {
  const text = String(value ?? '')
  const prefix = /^\s*[=+\-@]/.test(text) ? "'" : ''
  return '"' + prefix + text.replaceAll('"', '""') + '"'
}

export function serialize(list: ListEntry[], format: 'csv' | 'json' | 'xml') {
  const rows = list.map(({ anilistId, malId, titleRomaji, titleEnglish, status, progress, score, notes, startedAt, finishedAt }) =>
    ({ anilistId, malId, titleRomaji, titleEnglish, status, progress, score, notes, startedAt, finishedAt }))
  if (format === 'json') return JSON.stringify(rows, null, 2)
  if (format === 'csv') return rows.length ? [Object.keys(rows[0]).join(','),
    ...rows.map(row => Object.values(row).map(csv).join(','))].join('\r\n') : ''
  const statuses = { PlanToWatch: 'Plan to Watch', OnHold: 'On-Hold', Rewatching: 'Watching' }
  // XML 1.0 permits tab, LF, CR and these Unicode ranges.
  const escape = (s: string) => s
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return '<?xml version="1.0" encoding="UTF-8"?><myanimelist>' + rows.filter(e => e.malId).map(e =>
    `<anime><series_animedb_id>${e.malId}</series_animedb_id><series_title>${escape(e.titleRomaji)}</series_title>
    <my_status>${statuses[e.status as keyof typeof statuses] ?? e.status}</my_status>
    <my_rewatching>${Number(e.status === 'Rewatching')}</my_rewatching>
    <my_watched_episodes>${e.progress}</my_watched_episodes><my_score>${e.score ?? 0}</my_score>
    <my_start_date>${e.startedAt?.slice(0,10) ?? '0000-00-00'}</my_start_date>
    <my_finish_date>${e.finishedAt?.slice(0,10) ?? '0000-00-00'}</my_finish_date>
    <my_comments>${escape(e.notes ?? '')}</my_comments><update_on_import>1</update_on_import></anime>`
  ).join('') + '</myanimelist>'
}

export function download(list: ListEntry[], format: 'csv' | 'json' | 'xml') {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([serialize(list, format)], { type: 'application/octet-stream' }))
  link.download = 'anitether.' + format
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

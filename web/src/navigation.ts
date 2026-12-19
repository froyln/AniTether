import { browserStorage } from './browserStorage'
export function setTvMode(enabled: boolean) {
  document.documentElement.classList.toggle('tv', enabled)
  browserStorage.setItem('tv', String(enabled))
}

export function navigateKeys(event: KeyboardEvent) {
  if (event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return
  const active = document.activeElement
  if (active?.matches('input,textarea,select,video,[contenteditable]')) return
  if (event.key === '/') {
    event.preventDefault()
    document.querySelector<HTMLInputElement>('.topbar-search input')?.focus()
    return
  }
  if (event.key === 'k') {
    const video = document.querySelector('video')
    if (video) {
      if (video.paused) video.play().catch(() => video.focus())
      else video.pause()
    }
    return
  }
  if (!document.documentElement.classList.contains('tv') || !event.key.startsWith('Arrow')) return
  const controls = [...document.querySelectorAll<HTMLElement>('a[href],button:enabled,input,select,summary,video')]
    .filter(el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
  if (!controls.length) return
  event.preventDefault()
  if (!active || active === document.body) return controls[0].focus()
  const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight'
  const sign = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1
  const origin = active.getBoundingClientRect()
  let best = Infinity
  let target: HTMLElement | undefined
  for (const el of controls) {
    const rect = el.getBoundingClientRect()
    const dx = rect.left + rect.width / 2 - origin.left - origin.width / 2
    const dy = rect.top + rect.height / 2 - origin.top - origin.height / 2
    const forward = sign * (horizontal ? dx : dy)
    const distance = forward + 3 * Math.abs(horizontal ? dy : dx)
    if (forward > 1 && distance < best) { best = distance; target = el }
  }
  target?.focus()
  target?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

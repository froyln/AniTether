// Browser privacy settings can throw even when reading window.localStorage.
// Keep failed writes in this tab, including removals that must mask stale values.
const temporary = new Map<string, string | null>()

export const browserStorage = {
  getItem(key: string) {
    if (temporary.has(key)) return temporary.get(key) ?? null
    try { return localStorage.getItem(key) } catch { return null }
  },
  setItem(key: string, value: string) {
    try {
      localStorage.setItem(key, value)
      temporary.delete(key)
    } catch { temporary.set(key, value) }
  },
  removeItem(key: string) {
    try {
      localStorage.removeItem(key)
      temporary.delete(key)
    } catch { temporary.set(key, null) }
  },
}

import { test, expect } from '@playwright/test'

test('failed refresh invalidates the previous remote preview', async ({ page }) => {
  const entry = { anilistId: 1, titleRomaji: 'Example', progress: 1, status: 'Watching', sourceLinks: [], genres: [] }
  let reads = 0
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/me') return route.fulfill({ json: { id: 'a', displayName: 'Alice' } })
    if (path === '/api/list/1') return route.fulfill({ json: entry })
    if (path === '/api/anime/1' || path.endsWith('/resolve-links')) return route.fulfill({ json: { anime: entry, sourceLinks: [] } })
    if (path === '/api/external/anilist/1') return ++reads === 1
      ? route.fulfill({ json: { progress: 5, status: 'Watching', score: 8 } })
      : route.fulfill({ status: 502, json: { error: 'Refresh failed' } })
    return route.fulfill({ json: [] })
  })
  await page.goto('/anime/1')
  await page.getByText('Sync this title').click()
  await page.getByLabel('Access token').fill('test')
  const check = page.getByText('Check remote')
  const apply = page.getByText('Apply remote locally')
  await check.click()
  await expect(apply).toBeVisible()
  await check.click()
  await expect(page.getByText('Refresh failed')).toBeVisible()
  await expect(apply).toHaveCount(0)
})

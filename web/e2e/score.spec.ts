import { test, expect } from '@playwright/test'

for (const path of ['/list', '/anime/1']) {
  test('zero score stays zero on ' + path, async ({ page }) => {
    const entry = { anilistId: 1, titleRomaji: 'Example', score: 0, progress: 1, status: 'Watching', sourceLinks: [], genres: [] }
    await page.route('**/api/**', route => {
      const data: Record<string, unknown> = {
        '/api/me': { id: 'a', displayName: 'Alice' },
        '/api/list': [entry],
        '/api/list/1': entry,
        '/api/anime/1': { anime: entry, sourceLinks: [] },
        '/api/anime/1/resolve-links': { anime: entry, sourceLinks: [] },
      }
      return route.fulfill({ json: data[new URL(route.request().url()).pathname] ?? [] })
    })
    await page.goto(path)
    if (path === '/list') await page.getByRole('button', { name: 'Example', exact: true }).click()
    await expect(page.getByRole('combobox', { name: 'Score' })).toHaveValue('0')
  })
}

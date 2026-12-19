import { test, expect } from '@playwright/test'

const show = { anilistId: 1, titleRomaji: 'Test Show', status: 'Watching', progress: 1, score: 9, sourceLinks: [], updatedAt: '2026-01-01' }
const pick = { anilistId: 2, titleRomaji: 'Suggested Show' }
const sources = ['bad.webm', 'frame'].map((file, index) => ({
  id: String(index), name: file, healthy: true, embedUrlTemplate: 'https://player.test/{episode}/' + file
}))

test.beforeEach(async ({page}) => {
  await page.route('https://player.test/**', route => route.fulfill({status: route.request().url().endsWith('webm') ? 404 : 200, body: 'player'}))
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    const data: Record<string, unknown> = {
      '/api/me': { id: 'a', displayName: 'Alice' },
      '/api/list': route.request().method() === 'POST' ? {...pick, status:'PlanToWatch'} : [show],
      '/api/list/1': show,
      '/api/anime/1': { anime: show, sourceLinks: [] },
      '/api/sources': sources,
      '/api/calendar': [{ mediaId:1, episode:2, airingAt:Date.now()/1000 + 300 }],
      '/api/catalog/recommendations': [pick],
    }
    return route.fulfill({json: data[path] ?? []})
  })
})

test('mobile calendar, lazy recommendations and quick add', async ({page}) => {
  await page.setViewportSize({ width: 390, height: 480 })
  await page.goto('/')
  await expect(page.getByText('Test Show · Ep 2')).toBeVisible()
  await page.getByText('Recommended for you').scrollIntoViewIfNeeded()
  const add = page.getByLabel('Add Suggested Show to list')
  await add.click()
  await expect(add).toHaveCount(0)
  await page.keyboard.press('/')
  await expect(page.getByRole('searchbox')).toBeFocused()
})

test('direct media failure falls back without marking watched', async ({page}) => {
  await page.clock.install()
  let writes = 0
  page.on('request', req => { if (req.method() !== 'GET') writes++ })
  await page.goto('/anime/1/watch/2')
  await expect(page.locator('iframe')).toBeVisible()
  await page.clock.fastForward(305000)
  await expect(page.getByText(/Finished this episode/)).toBeVisible()
  expect(writes).toBe(0)
})

test('TV mode moves focus using arrow keys', async ({page}) => {
  await page.addInitScript(() => localStorage.setItem('tv','true'))
  await page.goto('/')
  await expect(page.getByText('Continue watching')).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('a.logo')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('link', {name:'Home'})).toBeFocused()
})

test('direct video resumes, creates a source-specific invite and requires playback before completion', async ({page}) => {
  await page.route('https://player.test/**', () => {})
  await page.route('**/api/rooms', route => route.fulfill({json: { id: '00000000-0000-0000-0000-000000000001' }}))
  const progress: string[] = []
  await page.route('**/api/list/1/apply-progress', route => {
    progress.push(route.request().postData()!)
    return route.fulfill({json: show})
  })
  await page.addInitScript(() => localStorage.setItem('position:a:1:2', '12.5'))
  await page.goto('/anime/1/watch/2', { waitUntil: 'domcontentloaded' })
  const player = page.locator('video')
  await expect(player).toBeVisible()
  await player.evaluate(el => {
    const media = el as HTMLVideoElement
    Object.defineProperty(media, 'duration', { value: 100 })
    Object.defineProperty(media, 'currentTime', { value: 0, writable: true })
    media.dispatchEvent(new Event('loadedmetadata'))
  })
  await expect(player).toHaveJSProperty('currentTime',12.5)
  await page.getByText('Watch together').click()
  await expect(page.getByLabel('Private invite')).toHaveValue(/source=0#room=/)
  await player.dispatchEvent('ended')
  await expect(page.getByText('✓ Mark as watched')).toBeVisible()
  await player.evaluate(el => {
    Object.defineProperty(el, 'played', { value: { length:1, start: () => 0, end: () => 95 } })
    el.dispatchEvent(new Event('ended'))
  })
  await expect.poll(() => progress.length).toBe(1)
  expect(JSON.parse(progress[0]).episode).toBe(2)
})

test('mark watched uses the server progress guard when a second device is ahead', async ({ page }) => {
  const writes: string[] = []
  await page.route('**/api/list/1', route => {
    if (route.request().method() === 'PATCH') writes.push('overwrite')
    return route.fulfill({ json: { ...show, revision: '42' } })
  })
  await page.route('**/api/list/1/apply-progress', route => {
    const body = route.request().postDataJSON()
    writes.push(body.episode + ':' + body.observedRevision)
    return route.fulfill({ json: { ...show, progress: 6, revision: '43' } })
  })
  await page.goto('/anime/1/watch/2?source=1')
  await page.getByRole('button', { name: '✓ Mark as watched' }).click()
  await expect.poll(() => writes).toEqual(['2:42'])
})

test('reporting a broken source leaves the replacement player reportable', async ({ page }) => {
  const frames = ['first', 'second'].map(id => ({
    id, name: id, healthy: true, embedUrlTemplate: 'https://player.test/{episode}/' + id,
  }))
  await page.route('**/api/sources', route => route.fulfill({ json: frames }))
  await page.goto('/anime/1/watch/2')
  await page.getByRole('button', { name: /Report problem/ }).click()
  await expect(page.locator('iframe')).toHaveAttribute('src', /second$/)
  await expect(page.locator('button.report')).toBeEnabled()
})

test('disabling alerts in another tab stays disabled on the next calendar tick', async ({ page, context }) => {
  await context.grantPermissions(['notifications'])
  await page.clock.install()
  await page.goto('/')
  await page.getByRole('button', { name: /Enable alerts/ }).click()
  const other = await context.newPage()
  await other.goto(new URL('/favicon.svg', page.url()).href)
  await other.evaluate(() => localStorage.removeItem('alerts:a'))
  await page.clock.fastForward(61000)
  await expect(page.getByRole('button', { name: /Enable alerts/ })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('alerts:a'))).toBeNull()
})

test('invalid episode URLs never load a player or offer progress changes', async ({ page }) => {
  await page.route('**/api/anime/1', route => route.fulfill({
    json: { anime: { ...show, episodes: 12, airingStatus: 'FINISHED' }, sourceLinks: [] },
  }))
  for (const episode of ['13', '0', '-1', '1.5', 'oops']) {
    await page.goto('/anime/1/watch/' + episode + '?source=1')
    await expect(page.getByRole('alert')).toContainText('Invalid episode')
    await expect(page.locator('video, iframe')).toHaveCount(0)
    await expect(page.getByText('✓ Mark as watched')).toHaveCount(0)
  }
})

test('following a watch room preserves the personal resume position', async ({ page }) => {
  await page.route('https://player.test/**', () => {})
  const key = 'position:a:1:2'
  await page.addInitScript(key => localStorage.setItem(key, '42'), key)
  await page.goto('/anime/1/watch/2#room=00000000-0000-0000-0000-000000000001', { waitUntil: 'domcontentloaded' })
  await expect(page.getByText(/Following host/)).toBeVisible()
  await page.locator('video').evaluate(el => {
    Object.defineProperty(el, 'currentTime', { value: 99 })
    window.dispatchEvent(new Event('pagehide'))
  })
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe('42')
  await page.locator('video').dispatchEvent('ended')
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe('42')
})

import { test, expect } from '@playwright/test'

test('blocked browser storage does not prevent startup or dashboard rendering', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Storage blocked', 'SecurityError') },
    })
  })
  await page.route('**/api/**', route => route.fulfill({
    json: route.request().url().endsWith('/me') ? { id: 'viewer', displayName: 'Viewer' } : [],
  }))
  await page.goto('/')
  await expect(page.getByText('Build your watchlist')).toBeVisible()
})

import { test, expect } from '@playwright/test'

test('My list recovers from a failed initial request without a page reload', async ({ page }) => {
  let attempts = 0
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/me') return route.fulfill({ json: { id: 'a', displayName: 'Alice' } })
    if (path === '/api/list' && !attempts++) return route.fulfill({ status: 503, json: {} })
    return route.fulfill({ json: [] })
  })
  await page.goto('/list')
  await expect(page.getByRole('alert')).toContainText('Could not load your list')
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('Your list is empty.')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

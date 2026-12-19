import { expect, test } from 'vitest'
import { serialize } from '../src/exportList'
import type { ListEntry } from '../src/api'

const item = { anilistId: 1, malId: 2, titleRomaji: 'A & B', status: 'Rewatching', notes: '=SUM("a")', progress: 3 } as ListEntry

test('MAL XML escapes text and skips unmapped titles', () => {
  const xml = serialize([item, {...item, malId: null}], 'xml')
  expect(xml.match(/<anime>/g)).toHaveLength(1)
  expect(xml).toContain('A &amp; B')
  expect(xml).toContain('<my_rewatching>1')
})

test('CSV neutralizes formulas and quotes, JSON preserves notes', () => {
  expect(serialize([item], 'csv')).toContain(`"'=SUM(""a"")"`)
  expect(JSON.parse(serialize([item], 'json'))[0].notes).toBe(item.notes)
})

test('MAL XML removes forbidden control characters without dropping Unicode or line breaks', () => {
  const xml = serialize([{ ...item, notes: '雪\u000b\n🌙\ufffe' }], 'xml')
  expect(xml).toContain('<my_comments>雪\n🌙</my_comments>')
})

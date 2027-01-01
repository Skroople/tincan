import { expect, test } from 'vitest'
import { fileType, isPicture } from '../src/renderer/src/lib/files'

test('a picture is recognised even when the system gives no usual type', () => {
  expect(fileType({ name: 'cat.JPG', type: '' })).toBe('image/jpeg')
  expect(fileType({ name: 'cat.jpg', type: 'image/jpg' })).toBe('image/jpeg')
  expect(fileType({ name: 'pasted', type: 'image/png' })).toBe('image/png')
  expect(isPicture({ type: 'image/svg+xml' })).toBe(true)
})

test('other files keep their type', () => {
  expect(fileType({ name: 'notes.pdf', type: 'application/pdf' })).toBe('application/pdf')
  expect(fileType({ name: 'page.png', type: 'text/html' })).toBe('text/html')
  expect(isPicture({ type: fileType({ name: 'photo.heic', type: 'image/heic' }) })).toBe(false)
})

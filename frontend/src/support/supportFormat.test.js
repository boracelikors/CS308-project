import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatDateTime, formatSize } from './supportFormat.js'

describe('support chat formats', () => {
  it('show only the time for today, and the date for other days', () => {
    const now = new Date(2026, 11, 29, 16, 0)
    assert.equal(formatDateTime(new Date(2026, 11, 29, 9, 5).toISOString(), now), '09:05')
    assert.equal(formatDateTime(new Date(2026, 11, 28, 14, 30).toISOString(), now), '28 Aralık 2026 14:30')
    assert.equal(formatDateTime('not a date', now), '')
  })

  it('show file sizes in a readable unit', () => {
    assert.equal(formatSize(300), '300 bytes')
    assert.equal(formatSize(46_080), '45 KB')
    assert.equal(formatSize(5 * 1024 * 1024), '5.0 MB')
  })
})

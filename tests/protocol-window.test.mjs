import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeWindows } from '../lib/protocol.mjs'

test('forwards structured unit metadata and keeps legacy windows intact', () => {
  const windows = normalizeWindows([
    {
      name: 'deepseek-v4.1-flash tokens (est.)',
      used: 0,
      limit: 200_000_000,
      display: '0 / ~200M',
      unit: '',
      kind: 'tokens',
      resourceType: 'estimated_tokens',
      estimate: true,
    },
    {
      name: 'Total credits',
      used: 1,
      amount: 2,
      limit: 3,
      unit: 'credits',
      resetsAt: null,
      display: '2 / 3',
    },
  ])

  assert.equal(windows.length, 2)
  const [meta, legacy] = windows
  assert.equal(meta.estimated, true)
  assert.equal(meta.kind, 'tokens')
  assert.equal(meta.resourceType, 'estimated_tokens')
  assert.equal(meta.unit, '')

  assert.equal(legacy.estimated, undefined)
  assert.equal(legacy.kind, undefined)
  assert.equal(legacy.unit, 'credits')
  assert.equal(legacy.amount, 2)
})

test('drops non-object windows instead of crashing the quota payload', () => {
  const windows = normalizeWindows([null, 'bad', 42, { name: 'Credits', unit: 'credits' }])
  assert.equal(windows.length, 1)
  assert.equal(windows[0].name, 'Credits')
})

test('does not invent unit metadata that the vendor did not send', () => {
  const [window] = normalizeWindows([{ name: 'Total credits', used: 0, limit: 100, unit: 'credits', display: '0 / 100' }])
  assert.equal(window.estimated, undefined)
  assert.equal(window.kind, undefined)
  assert.equal(window.resourceType, undefined)
})

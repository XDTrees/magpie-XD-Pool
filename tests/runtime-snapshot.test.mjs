import assert from 'node:assert/strict'
import test from 'node:test'

import { renderSnapshotScript } from '../src/runtime-snapshot.mjs'

test('renderSnapshotScript 输出可加载的全局快照', () => {
  const out = renderSnapshotScript({ channels: [], accounts: [], providerChoices: [] })
  assert.match(out, /^window\.__XDPOOL_HUB_SNAPSHOT__ = /)
  assert.doesNotMatch(out, /SECRET/)
})

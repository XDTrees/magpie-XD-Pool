import assert from 'node:assert/strict'
import test from 'node:test'

import { buildSnapshot } from '../src/snapshot.mjs'
import { CHANNELS } from '../src/channels.mjs'

test('buildSnapshot 汇总渠道状态', () => {
  const accounts = [{
    channelId: 'accio', providerId: 'xdpool-accio', accountId: 'a',
    access: 'TEST_ACCESS', displayName: 'Accio',
  }]
  const snap = buildSnapshot({ channels: CHANNELS, accounts, models: { accio: 15 } })

  assert.equal(snap.summary.total, 5)
  assert.equal(snap.summary.signedIn, 1)
  assert.equal(snap.channels.find(item => item.id === 'accio').signedIn, true)
  assert.equal(snap.channels.find(item => item.id === 'accio').source, 'dsh-import')
  assert.equal(snap.channels.find(item => item.id === 'marvis').signedIn, false)
})

test('buildSnapshot 不包含敏感字段', () => {
  const accounts = [{
    channelId: 'accio', providerId: 'xdpool-accio', accountId: 'a',
    access: 'SECRET_ACCESS', refresh: 'SECRET_REFRESH',
    displayName: 'Accio',
  }]
  const text = JSON.stringify(buildSnapshot({ channels: CHANNELS, accounts }))
  assert.ok(!text.includes('SECRET_ACCESS'))
  assert.ok(!text.includes('SECRET_REFRESH'))
  assert.ok(!text.includes('accessToken'))
  assert.ok(!text.includes('refreshToken'))
})

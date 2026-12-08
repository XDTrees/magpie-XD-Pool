import assert from 'node:assert/strict'
import test from 'node:test'

import { CHANNELS, PROVIDER_IDS, channelByProviderId } from '../src/channels.mjs'

test('渠道清单包含首期渠道', () => {
  const ids = CHANNELS.map(channel => channel.id)
  assert.deepEqual(ids, ['workbuddy', 'accio', 'magicrew', 'marvis', 'qiniu'])
})

test('provider id 唯一且带 xdpool 前缀', () => {
  assert.equal(new Set(PROVIDER_IDS).size, PROVIDER_IDS.length)
  assert.ok(PROVIDER_IDS.every(id => id.startsWith('xdpool-')))
})

test('可按 provider id 找到渠道', () => {
  assert.equal(channelByProviderId('xdpool-accio').id, 'accio')
  assert.equal(channelByProviderId('missing'), undefined)
})

test('渠道包含搜索别名与 Magpie provider 对照', () => {
  const accio = CHANNELS.find(channel => channel.id === 'accio')
  assert.equal(accio.magpieNativeProvider, 'accio')
  assert.deepEqual(accio.searchAliases, ['阿里', 'alibaba'])
})

test('WorkBuddy 使用 Magpie 原生登录入口', () => {
  const workbuddy = CHANNELS.find(channel => channel.id === 'workbuddy')
  assert.equal(workbuddy.magpieNativeProvider, 'workbuddy')
  assert.equal(workbuddy.loginHint, '在 Magpie 供应商页登录 workbuddy')
})

import assert from 'node:assert/strict'
import test from 'node:test'

import { buildProviderChoices } from '../src/provider-choices.mjs'
import { CHANNELS } from '../src/channels.mjs'

test('合并 Magpie provider 与 xdpool 渠道', () => {
  const choices = buildProviderChoices({
    channels: CHANNELS,
    magpieProviders: [
      { id: 'accio', name: 'Accio' },
      { id: 'hub-marvis', name: 'Marvis' },
    ],
  })

  const accio = choices.find(item => item.id === 'accio')
  assert.equal(accio.source, 'both')
  assert.equal(accio.providerId, 'accio')

  assert.equal(choices.find(item => item.id === 'xdpool-workbuddy'), undefined)
  assert.equal(choices.find(item => item.id === 'xdpool-marvis').source, 'xdpool')
})

test('providerChoices 可用于搜索', () => {
  const choices = buildProviderChoices({ channels: CHANNELS, magpieProviders: [] })
  const accio = choices.find(item => item.id === 'xdpool-accio')
  assert.match(accio.searchText, /阿里/)
})

test('仅原生登录渠道不会生成插件假 provider 选项', () => {
  const choices = buildProviderChoices({
    channels: CHANNELS,
    magpieProviders: [],
  })
  assert.equal(choices.find(item => item.id === 'xdpool-workbuddy'), undefined)
})

test('providerChoices 保留所有 Magpie provider 并标记来源', () => {
  const choices = buildProviderChoices({
    channels: CHANNELS,
    magpieProviders: [
      { id: 'workbuddy', name: 'WorkBuddy', signedIn: true },
      { id: 'zcode', name: 'ZCode', signedIn: true },
    ],
  })
  assert.equal(choices.find(item => item.id === 'zcode').source, 'magpie')
  assert.equal(choices.find(item => item.id === 'workbuddy').source, 'magpie')
  assert.equal(choices.find(item => item.id === 'workbuddy').loginHint, '在 Magpie 供应商页登录 workbuddy')
})

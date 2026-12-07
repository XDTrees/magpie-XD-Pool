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

  const workbuddy = choices.find(item => item.id === 'xdpool-workbuddy')
  assert.equal(workbuddy.source, 'xdpool')
})

test('providerChoices 可用于搜索', () => {
  const choices = buildProviderChoices({ channels: CHANNELS, magpieProviders: [] })
  const accio = choices.find(item => item.id === 'xdpool-accio')
  assert.match(accio.searchText, /阿里/)
})

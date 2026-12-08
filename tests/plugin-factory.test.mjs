import assert from 'node:assert/strict'
import test from 'node:test'

import { makeXdpoolPlugin } from '../src/plugin-factory.mjs'
import { CHANNELS } from '../src/channels.mjs'

test('工厂生成的函数注册单渠道 provider', async () => {
  const channel = CHANNELS.find(item => item.id === 'accio')
  const plugin = makeXdpoolPlugin(channel)
  const hooks = await plugin({})
  const cfg = {}
  await hooks.config(cfg)

  assert.equal(cfg.provider['xdpool-accio'].name, 'Accio（阿里）')
  assert.equal(cfg.provider['xdpool-accio'].npm, '@ai-sdk/openai-compatible')
  assert.equal(typeof hooks.auth.loader, 'function')
  assert.equal(hooks.auth.methods[0].type, 'api')
  assert.equal(hooks.provider.id, 'xdpool-accio')
})

test('loader 返回 Magpie 不会判为 nowhere 的 baseURL', async () => {
  const channel = CHANNELS.find(item => item.id === 'accio')
  const hooks = await makeXdpoolPlugin(channel)({})
  const loaded = await hooks.auth.loader(async () => ({ type: 'api', key: 'TEST_KEY' }))
  assert.equal(loaded.baseURL, 'https://xdpool-accio.invalid')
  assert.equal(loaded.apiKey, 'TEST_KEY')
})

test('WorkBuddy 只配置原生 provider，不再注册假 provider', async () => {
  const channel = CHANNELS.find(item => item.id === 'workbuddy')
  const hooks = await makeXdpoolPlugin(channel)({})
  const cfg = {}
  await hooks.config(cfg)
  assert.ok(cfg.provider.workbuddy)
  assert.equal(cfg.provider['xdpool-workbuddy'], undefined)
  assert.equal(hooks.auth, undefined)
})

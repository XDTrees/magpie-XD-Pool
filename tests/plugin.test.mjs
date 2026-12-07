import assert from 'node:assert/strict'
import test from 'node:test'

import plugin, { _internal } from '../index.mjs'

test('插件导出 Magpie 所需的 id 与 server', () => {
  assert.equal(plugin.id, 'xdpool')
  assert.equal(typeof plugin.server, 'function')
})

test('config 注册 xdpool provider 与默认网关', () => {
  const cfg = {}
  plugin.server().config(cfg)
  assert.equal(cfg.provider.xdpool.npm, '@ai-sdk/openai-compatible')
  assert.equal(cfg.provider.xdpool.api, 'http://127.0.0.1:3425/v1')
})

test('模型列表可从网关响应解析', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async url => {
    assert.equal(url, 'http://127.0.0.1:3425/v1/models')
    return {
      ok: true,
      json: async () => ({ data: [{ id: 'demo-model', name: 'Demo' }] }),
    }
  }
  try {
    const models = await _internal.discover('http://127.0.0.1:3425/v1')
    assert.deepEqual(models, [{
      id: 'demo-model',
      name: 'Demo',
      limit: { context: 128000, output: 8192 },
      tool_call: true,
    }])
  } finally {
    globalThis.fetch = originalFetch
  }
})

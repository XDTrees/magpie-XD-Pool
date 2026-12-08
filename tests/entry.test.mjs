import assert from 'node:assert/strict'
import test from 'node:test'

import * as entry from '../index.mjs'

test('入口函数导出都是 provider 工厂产物', async () => {
  const functions = Object.entries(entry).filter(([, value]) => typeof value === 'function')
  assert.equal(functions.length, 5)
  let nativeOnly = 0
  for (const [, plugin] of functions) {
    const hooks = await plugin({})
    assert.equal(typeof hooks.config, 'function')
    if (hooks.auth) {
      assert.equal(typeof hooks.auth.loader, 'function')
      assert.equal(typeof hooks.provider.models, 'function')
    } else {
      nativeOnly += 1
      assert.equal(typeof hooks.models, 'function')
    }
  }
  assert.equal(nativeOnly, 1)
})

test('入口不导出工厂或工具函数', () => {
  assert.equal(entry.makeXdpoolPlugin, undefined)
  assert.equal(entry.parseAggregate, undefined)
  assert.equal(entry.buildSnapshot, undefined)
})

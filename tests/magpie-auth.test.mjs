import assert from 'node:assert/strict'
import test from 'node:test'

import { importAccounts } from '../src/magpie-auth.mjs'

test('importAccounts 使用 client.auth.set 写入最小字段', async () => {
  const calls = []
  const client = { auth: { set: async (...args) => calls.push(args) } }
  const accounts = [{
    channelId: 'accio',
    providerId: 'xdpool-accio',
    accountId: 'accio-1',
    displayName: 'Accio 用户',
    access: 'TEST_ACCESS',
    refresh: 'TEST_REFRESH',
    expires: 4102444800000,
  }]

  const result = await importAccounts({ client }, accounts)

  assert.deepEqual(result, { imported: 1, skipped: 0, failed: 0 })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0][0], {
    path: { id: 'xdpool-accio' },
    body: {
      type: 'oauth',
      accountId: 'accio-1',
      access: 'TEST_ACCESS',
      refresh: 'TEST_REFRESH',
      expires: 4102444800000,
      channel: 'accio',
      name: 'Accio 用户',
    },
  })
})

test('importAccounts 在缺少 client.auth.set 时跳过', async () => {
  const result = await importAccounts({}, [{
    providerId: 'xdpool-accio', accountId: 'a', access: 'x',
  }])
  assert.deepEqual(result, { imported: 0, skipped: 1, failed: 0 })
})

test('importAccounts 单条失败不影响其他账号', async () => {
  const calls = []
  const client = { auth: { set: async (...args) => {
    calls.push(args)
    if (calls.length === 1) throw new Error('boom')
  } } }
  const result = await importAccounts({ client }, [
    { providerId: 'xdpool-accio', accountId: 'a', access: 'x' },
    { providerId: 'xdpool-accio', accountId: 'b', access: 'y' },
  ])
  assert.deepEqual(result, { imported: 1, skipped: 0, failed: 1 })
})

import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { readMagpieProviders } from '../src/magpie-providers.mjs'

function configDirWith(content) {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-providers-'))
  writeFileSync(join(dir, 'plugin-providers.json'), content)
  return dir
}

test('读取 Magpie provider 时只保留非敏感字段', () => {
  const dir = configDirWith(JSON.stringify([{
    id: 'workbuddy',
    name: 'WorkBuddy',
    signedIn: true,
    accounts: [{ key: 'SECRET_KEY', accountId: 'alice@example.com' }],
    models: { 'gpt-5': {} },
    api: 'SECRET_API',
    refresh: 'SECRET_REFRESH',
    token: 'SECRET_TOKEN',
  }]))

  const providers = readMagpieProviders(dir)

  assert.deepEqual(providers, [{
    id: 'workbuddy',
    name: 'WorkBuddy',
    signedIn: true,
    accountCount: 1,
    modelCount: 1,
  }])
})

test('provider 文件不存在或不是数组时返回空列表', () => {
  const missing = mkdtempSync(join(tmpdir(), 'magpie-providers-'))
  const invalid = configDirWith('{"id":"workbuddy"}')

  assert.deepEqual(readMagpieProviders(missing), [])
  assert.deepEqual(readMagpieProviders(invalid), [])
})

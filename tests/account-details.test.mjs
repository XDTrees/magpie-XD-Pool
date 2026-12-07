import assert from 'node:assert/strict'
import test from 'node:test'

import { toAccountDetail, redactAccount } from '../src/account-details.mjs'

test('邮箱账号脱敏只保留首尾', () => {
  assert.equal(redactAccount('alice@example.com'), 'al***com')
})

test('非邮箱账号保留前 3 后 2', () => {
  assert.equal(redactAccount('accio-long-account-123'), 'acc***23')
})

test('toAccountDetail 只保留非敏感字段', () => {
  const row = {
    channelId: 'accio',
    accountId: 'alice@example.com',
    displayName: 'Alice',
    status: 'active',
    modelCount: 15,
    quotaText: '今日 120/500',
    expiresAt: 4102444800000,
    source: 'dsh',
    importedToMagpie: false,
    access: 'SECRET_ACCESS',
    refreshToken: 'SECRET_REFRESH',
  }
  const detail = toAccountDetail(row)
  assert.equal(detail.maskedAccount, 'al***com')
  assert.equal(detail.status, 'active')
  assert.equal(detail.quotaText, '今日 120/500')
  assert.equal(JSON.stringify(detail).includes('SECRET'), false)
})

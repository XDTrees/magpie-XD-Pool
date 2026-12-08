import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { parseAggregate, readDshAccounts } from '../src/dsh-store.mjs'
import { CHANNELS } from '../src/channels.mjs'

const fixture = new URL('../fixtures/aggregate.json', import.meta.url)

test('parseAggregate 只返回识别渠道的账号摘要', () => {
  const rows = parseAggregate({
    accounts: [
      { id: 'a', provider: 'accio', credential: { accessToken: 'x' } },
      { id: 'b', provider: 'unknown', credential: { accessToken: 'y' } },
    ],
  }, CHANNELS)

  assert.equal(rows.length, 1)
  assert.equal(rows[0].channelId, 'accio')
  assert.equal(rows[0].accountId, 'a')
  assert.equal(rows[0].access, 'x')
})

test('parseAggregate 跳过没有 access 的账号', () => {
  const rows = parseAggregate({
    accounts: [{ id: 'a', provider: 'accio', credential: {} }],
  }, CHANNELS)
  assert.deepEqual(rows, [])
})

test('readDshAccounts 从指定路径读取 fixture', async () => {
  const home = mkdtempSync(join(tmpdir(), 'xdpool-home-'))
  mkdirSync(join(home, '.xdpool'))
  copyFileSync(fixture, join(home, '.xdpool', 'aggregate.json'))
  const rows = await readDshAccounts(home, CHANNELS)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map(row => row.channelId).sort(), ['accio', 'workbuddy'])
})

test('readDshAccounts 在 aggregate 为空时读取 accounts.json', async () => {
  const home = mkdtempSync(join(tmpdir(), 'xdpool-home-'))
  const dir = join(home, '.xdpool')
  mkdirSync(dir)
  writeFileSync(join(dir, 'aggregate.json'), JSON.stringify({ version: 1 }))
  writeFileSync(join(dir, 'accounts.json'), JSON.stringify({
    version: 1,
    accounts: [{ id: 'wb-1', provider: 'workbuddy-cn', label: '用户一', credential: { accessToken: 'TEST_ACCESS' } }],
  }))

  const rows = await readDshAccounts(home, CHANNELS)

  assert.equal(rows.length, 1)
  assert.equal(rows[0].channelId, 'workbuddy')
  assert.equal(rows[0].displayName, '用户一')
  assert.equal(rows[0].access, 'TEST_ACCESS')
})

test('parseAggregate 从 credential.sourcePath 识别 channel-pack 账号', () => {
  const rows = parseAggregate({
    accounts: [{
      id: 'wb-local',
      label: 'aosi526#f789bb91',
      credential: {
        accessToken: 'x',
        sourcePath: 'channel-pack:workbuddy:WORKBUDDY_ACCOUNT_1',
      },
    }],
  }, CHANNELS)

  assert.equal(rows.length, 1)
  assert.equal(rows[0].channelId, 'workbuddy')
  assert.equal(rows[0].displayName, 'aosi526#f789bb91')
})

test('parseAggregate 使用 label 作为本机账号显示名', () => {
  const rows = parseAggregate({
    accounts: [{
      id: 'wb-1',
      provider: 'workbuddy-cn',
      label: '用户一',
      credential: { accessToken: 'x' },
    }],
  }, CHANNELS)
  assert.equal(rows[0].displayName, '用户一')
})

test('parseAggregate 保留账号详情字段', () => {
  const rows = parseAggregate({
    accounts: [{
      id: 'accio-1',
      provider: 'accio',
      displayName: 'Accio 用户',
      status: 'active',
      modelCount: 15,
      quotaText: '今日 120/500',
      credential: { accessToken: 'x' },
    }],
  }, CHANNELS)
  assert.equal(rows[0].status, 'active')
  assert.equal(rows[0].modelCount, 15)
  assert.equal(rows[0].quotaText, '今日 120/500')
})

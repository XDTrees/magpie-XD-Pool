import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('页面包含搜索框、表格容器和快照脚本', () => {
  const html = readFileSync(new URL('../page/index.html', import.meta.url), 'utf8')
  assert.match(html, /id="channel-search"/)
  assert.match(html, /id="account-table"/)
  assert.match(html, /snapshot\.js/)
})

test('app.js 只读取快照并渲染表格', () => {
  const js = readFileSync(new URL('../page/app.js', import.meta.url), 'utf8')
  assert.match(js, /__XDPOOL_HUB_SNAPSHOT__/)
  assert.match(js, /search/)
  assert.doesNotMatch(js, /fetch\(/)
  assert.match(js, /try\s*\{/)
  assert.match(js, /catch/)
  assert.doesNotMatch(js, /\.closest\(/)
})

test('snapshot.js 暴露全局快照', () => {
  const js = readFileSync(new URL('../page/snapshot.js', import.meta.url), 'utf8')
  assert.match(js, /window\.__XDPOOL_HUB_SNAPSHOT__/)
})

test('页面是账号池两栏布局', () => {
  const html = readFileSync(new URL('../page/index.html', import.meta.url), 'utf8')
  assert.match(html, /id="channel-search"/)
  assert.match(html, /id="channel-list"/)
  assert.match(html, /id="account-table"/)
})

test('app.js 按渠道切换账号详情', () => {
  const js = readFileSync(new URL('../page/app.js', import.meta.url), 'utf8')
  assert.match(js, /channel-list/)
  assert.match(js, /account-table/)
  assert.match(js, /providerChoices/)
  assert.doesNotMatch(js, /fetch\(/)
  assert.doesNotMatch(js, /magpie\.read\(/)
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('页面包含搜索框、表格容器和快照脚本', () => {
  const html = readFileSync(new URL('../page/index.html', import.meta.url), 'utf8')
  assert.match(html, /id="search"/)
  assert.match(html, /id="channel-table"/)
  assert.match(html, /snapshot\.js/)
})

test('app.js 只读取快照并渲染表格', () => {
  const js = readFileSync(new URL('../page/app.js', import.meta.url), 'utf8')
  assert.match(js, /__XDPOOL_HUB_SNAPSHOT__/)
  assert.match(js, /search/)
  assert.doesNotMatch(js, /fetch\(/)
})

test('snapshot.js 暴露全局快照', () => {
  const js = readFileSync(new URL('../page/snapshot.js', import.meta.url), 'utf8')
  assert.match(js, /window\.__XDPOOL_HUB_SNAPSHOT__/)
})

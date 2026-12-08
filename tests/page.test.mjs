import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const html = readFileSync(new URL('../page/index.html', import.meta.url), 'utf8')
const js = readFileSync(new URL('../page/app.js', import.meta.url), 'utf8')

test('页面使用 dsh-xdpool 的三栏设计类', () => {
  for (const cls of ['app', 'rail', 'list', 'main', 'ch', 'mhead', 'mbody', 'kpis', 'sec', 'accts', 'acct']) {
    assert.match(html, new RegExp(`class="[^"]*\\b${cls}\\b`), `缺少 ${cls}`)
  }
  assert.doesNotMatch(html, /xdpool-app|xdpool-channels|xdpool-detail/)
})

test('页面加载设计稿样式和快照脚本', () => {
  for (const file of ['tokens.css', 'app.css', 'icons.css', 'channel-colors.css', 'mobile.css']) {
    const href = `./design/${file}`
    assert.match(html, new RegExp(href.replace('.', '\\.')))
    assert.ok(existsSync(new URL(`../page/design/${file}`, import.meta.url)), `${file} missing`)
  }
  assert.match(html, /id="channel-search"/)
  assert.match(html, /id="channel-list"/)
  assert.match(html, /id="account-list"/)
  assert.match(html, /snapshot\.js/)
})

test('app.js 只读取快照并渲染账号池', () => {
  assert.match(js, /__XDPOOL_HUB_SNAPSHOT__/)
  assert.match(js, /providerChoices/)
  assert.match(js, /data-id/)
  assert.match(js, /try\s*\{/)
  assert.match(js, /catch/)
  assert.doesNotMatch(js, /fetch\(/)
  assert.doesNotMatch(js, /magpie\.read\(/)
  assert.doesNotMatch(js, /\.closest\(/)
})

test('snapshot.js 暴露全局快照', () => {
  const snapshot = readFileSync(new URL('../page/snapshot.js', import.meta.url), 'utf8')
  assert.match(snapshot, /window\.__XDPOOL_HUB_SNAPSHOT__/)
})

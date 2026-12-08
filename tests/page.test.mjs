import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const html = readFileSync(new URL('../page/index.html', import.meta.url), 'utf8')
const js = readFileSync(new URL('../page/app.js', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('页面遵循 Magpie bridge 契约', () => {
  assert.match(html, /<script src="_magpie\/bridge\.js"><\/script>/)
  assert.match(html, /<script src="snapshot\.js"><\/script>/)
  assert.match(html, /<script src="app\.js" defer><\/script>/)
  assert.match(html, /id="channel-search"/)
  assert.match(html, /id="channels"/)
  assert.match(html, /id="accounts"/)
})

test('页面不加载不受支持的外部设计样式', () => {
  assert.doesNotMatch(html, /design\//)
  assert.doesNotMatch(html, /<link[^>]+stylesheet/)
})

test('插件声明 providers:list 只读权限', () => {
  assert.ok(pkg.permissions.includes('providers:list'))
})

test('app.js 读取 providers:list 合并全量渠道且失败时降级', () => {
  assert.match(js, /\.read\(["']providers:list["']\)/)
  assert.match(js, /Promise\.resolve\(\)\.then\(main\)/)
  assert.match(js, /catch/)
  assert.doesNotMatch(js, /magpie\.read\(["']plugin-auth\.json/)
})

test('app.js 用微任务启动并捕获错误', () => {
  assert.match(js, /Promise\.resolve\(\)\.then\(main\)\.catch/)
  assert.match(js, /__XDPOOL_HUB_SNAPSHOT__/)
  assert.match(js, /providerChoices/)
  assert.match(js, /data-id/)
  assert.doesNotMatch(js, /fetch\(/)
  assert.doesNotMatch(js, /magpie\.read\(/)
})

test('snapshot.js 暴露全局快照', () => {
  const snapshot = readFileSync(new URL('../page/snapshot.js', import.meta.url), 'utf8')
  assert.match(snapshot, /window\.__XDPOOL_HUB_SNAPSHOT__/)
})

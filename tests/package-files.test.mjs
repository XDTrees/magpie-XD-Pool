import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('package.json 声明 magpie.page', () => {
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.magpie.page.title, 'XDPool Hub')
  assert.equal(pkg.magpie.page.file, 'page/index.html')
})

test('files 覆盖所有运行时文件', () => {
  assert.ok(pkg.files.includes('index.mjs'))
  assert.ok(pkg.files.includes('src'))
  assert.ok(pkg.files.includes('page'))
  for (const file of ['index.mjs', 'src/magpie-providers.mjs', 'page/index.html', 'page/app.js', 'page/snapshot.js']) {
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), `${file} missing on disk`)
  }
})

test('keywords 包含 magpie-plugin', () => {
  assert.ok(pkg.keywords.includes('magpie-plugin'))
})
